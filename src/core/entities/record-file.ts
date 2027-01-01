/**
 * How every kind of record in `<vault>/.teka/entities/` is read and written: one file each, only over the version
 * that was opened, and a tombstone instead of a delete. Keys this version does not know are kept.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ENTITY_SCHEMA_VERSION, type EntityEnvelope } from '../../shared/entities';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const isText = (value: unknown): value is string => typeof value === 'string';
export const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText);
export const hasTexts = (value: unknown, keys: readonly string[]): boolean =>
  isObject(value) && keys.every((key) => isText(value[key]));
export const isListOf = (value: unknown, keys: readonly string[]): boolean =>
  Array.isArray(value) && value.every((item) => hasTexts(item, keys));

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export interface RecordKind {
  kind: string;
  prefix: string;
  /** How a sentence names one: “venue”, “person”. */
  noun: string;
  /** Whether the parts of a record that is not deleted can be understood. */
  readable: (raw: Json) => boolean;
  /** What another vault may be given. The revision changes only when this does. */
  publicPart: (raw: Json) => unknown;
}

export interface RawRecord {
  raw: Json;
  token: string;
  readOnly: boolean;
  deleted: boolean;
}

export interface StoredRecord<T> {
  record: T;
  token: string;
  readOnly: boolean;
}

export function entitiesDir(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'entities');
}

export const isRecordId = (prefix: string, id: string): boolean =>
  new RegExp(`^${prefix}_${UUID}$`).test(id);

const newer = (kind: RecordKind): string =>
  `This ${kind.noun} was saved by a newer TEKA, so nothing was changed. Update TEKA to edit it.`;

function recordPath(vaultRoot: string, kind: RecordKind, id: string): string {
  // The id becomes a file name, so nothing else may pass.
  if (!isRecordId(kind.prefix, id)) {
    throw new Error(`That ${kind.noun} could not be found, so nothing was changed.`);
  }
  return path.join(entitiesDir(vaultRoot), `${id}.json`);
}

function envelopeReadable(value: Json): boolean {
  return (
    hasTexts(value, ['revision', 'originVaultId', 'createdAt', 'updatedAt']) &&
    isTextList(value.ancestors)
  );
}

/** Null when there is no such file; throws when it cannot be understood. Never writes. */
export function readRecord(vaultRoot: string, kind: RecordKind, id: string): RawRecord | null {
  const filePath = recordPath(vaultRoot, kind, id);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`A ${kind.noun} could not be read, so nothing was changed. Try again.`, {
      cause: err,
    });
  }
  const damaged = `The ${kind.noun} file “${path.basename(filePath)}” is damaged. TEKA left it as it is. Restore it from a backup.`;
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
  if (raw.kind !== kind.kind || !envelopeReadable(raw) || (!deleted && !kind.readable(raw))) {
    throw new Error(readOnly ? newer(kind) : damaged);
  }
  return { raw, token: crypto.createHash('sha256').update(bytes).digest('hex'), readOnly, deleted };
}

export const stored = <T extends EntityEnvelope>({
  raw,
  token,
  readOnly,
}: RawRecord): StoredRecord<T> => ({ record: raw as unknown as T, token, readOnly });

/**
 * Every record of one kind. `isOurs` says which file names this kind answers for, so that a stray file is
 * reported once.
 */
export function listRecords<T extends EntityEnvelope>(
  vaultRoot: string,
  kind: RecordKind,
  isOurs: (fileName: string) => boolean,
  words: { unreadable: string; folder: string },
): { records: StoredRecord<T>[]; problems: string[] } {
  let names: string[];
  try {
    names = fs.readdirSync(entitiesDir(vaultRoot)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { records: [], problems: [] };
    throw new Error(words.unreadable, { cause: err });
  }
  const records: StoredRecord<T>[] = [];
  const problems: string[] = [];
  for (const name of names) {
    if (name.startsWith('.') || name.includes('.json.tmp-') || !isOurs(name)) continue;
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !isRecordId(kind.prefix, id)) {
      problems.push(
        `“${name}” in the ${words.folder} folder was not read. It may be a second copy made by your sync service; TEKA left it as it is.`,
      );
      continue;
    }
    try {
      const found = readRecord(vaultRoot, kind, id);
      if (found && !found.deleted) records.push(stored<T>(found));
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { records, problems };
}

/** Replaces the whole file. The caller has checked what is there now. */
export function writeRecord(
  vaultRoot: string,
  kind: RecordKind,
  id: string,
  payload: object,
): RawRecord {
  const filePath = recordPath(vaultRoot, kind, id);
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(filePath, payload, { createDir: false });
  return readRecord(vaultRoot, kind, id)!;
}

export function createRecord(
  vaultRoot: string,
  kind: RecordKind,
  originVaultId: string,
  parts: Json,
): RawRecord {
  const id = `${kind.prefix}_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  return writeRecord(vaultRoot, kind, id, {
    schemaVersion: ENTITY_SCHEMA_VERSION,
    id,
    kind: kind.kind,
    revision: crypto.randomUUID(),
    ancestors: [],
    originVaultId,
    createdAt: now,
    updatedAt: now,
    ...parts,
  });
}

/** The record as it was opened; refuses when it has changed since. */
export function readUnchanged(
  vaultRoot: string,
  kind: RecordKind,
  id: string,
  token: string,
): RawRecord {
  const current = readRecord(vaultRoot, kind, id);
  if (current?.readOnly) throw new Error(newer(kind));
  if (!current || current.deleted || current.token !== token) {
    throw new Error(
      `This ${kind.noun} was changed somewhere else since you opened it, so nothing was saved. Open it again to see the newer version, then make your change.`,
    );
  }
  return current;
}

/** The same text for the same content, whatever order the keys are in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    isObject(item) ? Object.fromEntries(Object.entries(item).sort()) : item,
  );

const nextRevision = (raw: Json) => ({
  revision: crypto.randomUUID(),
  ancestors: [...(raw.ancestors as string[]), raw.revision as string],
});

/** Writes `parts` over the record. A change to private details alone keeps the revision. */
export function replaceRecord(
  vaultRoot: string,
  kind: RecordKind,
  current: RawRecord,
  parts: Json,
): RawRecord {
  const { raw } = current;
  const next: Json = { ...raw, ...parts };
  const changed = canonical(kind.publicPart(next)) !== canonical(kind.publicPart(raw));
  return writeRecord(vaultRoot, kind, raw.id as string, {
    ...next,
    ...(changed ? nextRevision(raw) : {}),
    updatedAt: new Date().toISOString(),
  });
}

/** Leaves a tombstone: which record and which version was deleted, and nothing it said. */
export function tombstoneRecord(vaultRoot: string, kind: RecordKind, current: RawRecord): void {
  const { raw } = current;
  const now = new Date().toISOString();
  writeRecord(vaultRoot, kind, raw.id as string, {
    schemaVersion: ENTITY_SCHEMA_VERSION,
    id: raw.id,
    kind: kind.kind,
    ...nextRevision(raw),
    updatedAt: now,
    originVaultId: raw.originVaultId,
    createdAt: raw.createdAt,
    deletedAt: now,
  });
}
