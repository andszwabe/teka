import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  emptyVenueDetails,
  ENTITY_SCHEMA_VERSION,
  type StoredVenue,
  type VenueDetails,
  type VenueRecord,
  type VenueRecordList,
} from '../../shared/entities';
import { isPermanentEventId } from '../db/entity-identity';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';

const CHANGED_ELSEWHERE =
  'This venue was changed somewhere else since you opened it, so nothing was saved. Open it again to see the newer version, then make your change.';
const NEWER = 'This venue was saved by a newer TEKA, so nothing was changed. Update TEKA to edit it.';
const NOT_FOUND = 'That venue could not be found, so nothing was changed.';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const VENUE_ID = new RegExp(`^ven_${UUID}$`);
/** A record of another kind, which a later TEKA keeps in the same folder. */
const OTHER_KIND_FILE = new RegExp(`^(?!ven_)[a-z]+_${UUID}\\.json$`);

export function entitiesDir(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'entities');
}

function venuePath(vaultRoot: string, id: string): string {
  // The id becomes a file name, so nothing else may pass.
  if (!VENUE_ID.test(id)) throw new Error(NOT_FOUND);
  return path.join(entitiesDir(vaultRoot), `${id}.json`);
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText);
const hasTexts = (value: unknown, keys: readonly string[]): boolean =>
  isObject(value) && keys.every((key) => isText(value[key]));
const isListOf = (value: unknown, keys: readonly string[]): boolean =>
  Array.isArray(value) && value.every((item) => hasTexts(item, keys));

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

function envelopeReadable(value: Json): boolean {
  return (
    hasTexts(value, ['revision', 'originVaultId', 'createdAt', 'updatedAt']) &&
    isTextList(value.ancestors)
  );
}

interface RawVenue {
  raw: Json;
  token: string;
  readOnly: boolean;
  deleted: boolean;
}

/** Null when there is no such file; throws when it cannot be understood. Never writes. */
function readRaw(filePath: string, id: string): RawVenue | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('A venue could not be read, so nothing was changed. Try again.', { cause: err });
  }
  const damaged = `The venue file “${path.basename(filePath)}” is damaged. TEKA left it as it is. Restore it from a backup.`;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new Error(damaged, { cause: err });
  }
  if (!isObject(raw) || typeof raw.schemaVersion !== 'number' || raw.id !== id) {
    throw new Error(damaged);
  }
  const readOnly = raw.schemaVersion > ENTITY_SCHEMA_VERSION;
  const deleted = isText(raw.deletedAt);
  if (raw.kind !== 'venue' || !envelopeReadable(raw) || (!deleted && !detailsReadable(raw))) {
    throw new Error(readOnly ? NEWER : damaged);
  }
  return { raw, token: crypto.createHash('sha256').update(bytes).digest('hex'), readOnly, deleted };
}

const stored = ({ raw, token, readOnly }: RawVenue): StoredVenue => ({
  record: raw as unknown as VenueRecord,
  token,
  readOnly,
});

export function readVenues(vaultRoot: string): VenueRecordList {
  const dir = entitiesDir(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { venues: [], problems: [] };
    throw new Error('Your venues could not be read. Nothing was changed. Try again.', {
      cause: err,
    });
  }
  const venues: StoredVenue[] = [];
  const problems: string[] = [];
  for (const name of names) {
    if (name.startsWith('.') || name.includes('.json.tmp-') || OTHER_KIND_FILE.test(name)) continue;
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !VENUE_ID.test(id)) {
      problems.push(
        `“${name}” in the venues folder was not read. It may be a second copy made by your sync service; TEKA left it as it is.`,
      );
      continue;
    }
    try {
      const found = readRaw(path.join(dir, name), id);
      if (found && !found.deleted) venues.push(stored(found));
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  venues.sort((a, b) => a.record.public.name.localeCompare(b.record.public.name));
  return { venues, problems };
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

function write(vaultRoot: string, filePath: string, id: string, payload: object): RawVenue {
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(filePath, payload, { createDir: false });
  return readRaw(filePath, id)!;
}

export function createVenue(
  vaultRoot: string,
  originVaultId: string,
  details: VenueDetails,
): StoredVenue {
  const id = `ven_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  return stored(
    write(vaultRoot, venuePath(vaultRoot, id), id, {
      schemaVersion: ENTITY_SCHEMA_VERSION,
      id,
      kind: 'venue',
      revision: crypto.randomUUID(),
      ancestors: [],
      originVaultId,
      createdAt: now,
      updatedAt: now,
      ...merged(details, {}),
    }),
  );
}

function readUnchanged(filePath: string, id: string, token: string): RawVenue {
  const current = readRaw(filePath, id);
  if (current?.readOnly) throw new Error(NEWER);
  if (!current || current.deleted || current.token !== token) throw new Error(CHANGED_ELSEWHERE);
  return current;
}

function nextRevision(raw: Json) {
  return {
    revision: crypto.randomUUID(),
    ancestors: [...(raw.ancestors as string[]), raw.revision as string],
    updatedAt: new Date().toISOString(),
  };
}

export function saveVenue(
  vaultRoot: string,
  id: string,
  details: VenueDetails,
  token: string,
): StoredVenue {
  const filePath = venuePath(vaultRoot, id);
  const { raw } = readUnchanged(filePath, id, token);
  return stored(
    write(vaultRoot, filePath, id, {
      ...raw,
      ...merged(details, raw),
      ...nextRevision(raw),
    }),
  );
}

/** Leaves a tombstone: which record and which version was deleted, and nothing it said. */
export function deleteVenue(vaultRoot: string, id: string, token: string): void {
  const filePath = venuePath(vaultRoot, id);
  const { raw } = readUnchanged(filePath, id, token);
  const next = nextRevision(raw);
  write(vaultRoot, filePath, id, {
    schemaVersion: ENTITY_SCHEMA_VERSION,
    id,
    kind: 'venue',
    ...next,
    originVaultId: raw.originVaultId,
    createdAt: raw.createdAt,
    deletedAt: next.updatedAt,
  });
}
