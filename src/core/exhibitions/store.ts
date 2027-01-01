import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ExhibitionArtist,
  ExhibitionAttachment,
  ExhibitionDetails,
  ExhibitionRecord,
} from '../../shared/exhibitions';
import { isPermanentEventId } from '../db/entity-identity';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';

const SCHEMA_VERSION = 1;

const CHANGED_ELSEWHERE =
  'This exhibition was changed somewhere else since you opened it, so nothing was saved. Open it again to see the newer version, then make your change.';
const NEWER =
  'This exhibition was saved by a newer TEKA, so nothing was changed. Update TEKA to edit it.';

export interface StoredExhibition {
  record: ExhibitionRecord;
  revision: string;
  readOnly: boolean;
}

export function exhibitionsDir(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'exhibitions');
}

function exhibitionPath(vaultRoot: string, eventId: string): string {
  // The id becomes a file name, so nothing else may pass.
  if (!isPermanentEventId(eventId)) throw new Error('That exhibition could not be found.');
  return path.join(exhibitionsDir(vaultRoot), `${eventId}.json`);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';

function isPhotoRef(value: unknown): boolean {
  if (!isObject(value) || !isText(value.file)) return false;
  return isText(value.documentId) || isText(value.contentHash);
}

function isAttachment(value: unknown): value is ExhibitionAttachment {
  if (!isObject(value) || !isText(value.kind)) return false;
  if (value.kind === 'shot') {
    return isText(value.label) && Array.isArray(value.photos) && value.photos.every(isPhotoRef);
  }
  if (value.kind === 'work') return isText(value.artworkInvNo) && isText(value.title);
  if (value.kind === 'pdfPage') {
    return (
      isText(value.file) &&
      isText(value.sha256) &&
      typeof value.sizeBytes === 'number' &&
      Number.isInteger(value.page) &&
      (value.page as number) >= 1
    );
  }
  // A kind from a later build is carried along untouched.
  return true;
}

const isArtist = (value: unknown): value is ExhibitionArtist =>
  isObject(value) && isText(value.name);

/** Empty, or a day that exists: `Date.parse` alone rolls 30 February into March. */
const isDate = (value: string): boolean => {
  if (value === '') return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
};

/** What is wrong with the details, in plain words, or null. */
function detailsProblem(value: Record<string, unknown>): string | null {
  for (const key of ['title', 'startDate', 'endDate', 'venue', 'city', 'text']) {
    if (!isText(value[key])) return 'Some of its details are not readable.';
  }
  if (!(value.title as string).trim()) return 'Give the exhibition a title.';
  const start = value.startDate as string;
  const end = value.endDate as string;
  if (!isDate(start) || !isDate(end)) return 'Enter the dates as year, month and day.';
  if (start && end && end < start) return 'The closing date is before the opening date.';
  if (value.status !== 'planned' && value.status !== 'past') return 'Choose planned or past.';
  if (!Array.isArray(value.coCurators) || !value.coCurators.every(isText)) {
    return 'The list of co-curators is not readable.';
  }
  if (!Array.isArray(value.artists) || !value.artists.every(isArtist)) {
    return 'The list of artists is not readable.';
  }
  if (!Array.isArray(value.attachments) || !value.attachments.every(isAttachment)) {
    return 'The list of attachments is not readable.';
  }
  return null;
}

interface RawExhibition extends StoredExhibition {
  raw: Record<string, unknown>;
}

/** Null when there is no such file; throws when it cannot be understood. Never writes. */
function readRaw(filePath: string, eventId: string): RawExhibition | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('An exhibition could not be read, so nothing was changed. Try again.', {
      cause: err,
    });
  }
  const damaged = `The exhibition file “${path.basename(filePath)}” is damaged. TEKA left it as it is. Restore it from a backup.`;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new Error(damaged, { cause: err });
  }
  if (!isObject(raw) || typeof raw.schemaVersion !== 'number' || raw.eventId !== eventId) {
    throw new Error(damaged);
  }
  const readOnly = raw.schemaVersion > SCHEMA_VERSION;
  if (detailsProblem(raw) !== null) throw new Error(readOnly ? NEWER : damaged);
  return {
    raw,
    record: raw as unknown as ExhibitionRecord,
    revision: crypto.createHash('sha256').update(bytes).digest('hex'),
    readOnly,
  };
}

export function readExhibitions(vaultRoot: string): {
  exhibitions: StoredExhibition[];
  problems: string[];
} {
  const dir = exhibitionsDir(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { exhibitions: [], problems: [] };
    throw new Error('Your exhibitions could not be read. Nothing was changed. Try again.', {
      cause: err,
    });
  }
  const exhibitions: StoredExhibition[] = [];
  const problems: string[] = [];
  for (const name of names) {
    if (name.startsWith('.') || name.includes('.json.tmp-')) continue;
    const eventId = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !isPermanentEventId(eventId)) {
      problems.push(
        `“${name}” in the exhibitions folder was not read. It may be a second copy made by your sync service; TEKA left it as it is.`,
      );
      continue;
    }
    try {
      const found = readRaw(path.join(dir, name), eventId);
      if (found) {
        const { record, revision, readOnly } = found;
        exhibitions.push({ record, revision, readOnly });
      }
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { exhibitions, problems };
}

function write(
  vaultRoot: string,
  filePath: string,
  eventId: string,
  payload: Record<string, unknown>,
): StoredExhibition {
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(filePath, payload, { createDir: false });
  const saved = readRaw(filePath, eventId)!;
  return { record: saved.record, revision: saved.revision, readOnly: false };
}

function payloadFrom(
  eventId: string,
  details: ExhibitionDetails,
  existing: Record<string, unknown> = {},
): Record<string, unknown> {
  const payload = {
    ...existing,
    ...details,
    title: isText(details.title) ? details.title.trim() : details.title,
    schemaVersion: SCHEMA_VERSION,
    eventId,
  } as Record<string, unknown>;
  const problem = detailsProblem(payload);
  if (problem) throw new Error(`${problem} Nothing was saved.`);
  return payload;
}

export function createExhibition(
  vaultRoot: string,
  eventId: string,
  details: ExhibitionDetails,
): StoredExhibition {
  const filePath = exhibitionPath(vaultRoot, eventId);
  if (fs.existsSync(filePath)) {
    throw new Error('There is already an exhibition for that event. Nothing was changed.');
  }
  return write(vaultRoot, filePath, eventId, payloadFrom(eventId, details));
}

function readUnchanged(filePath: string, eventId: string, revision: string): RawExhibition {
  const current = readRaw(filePath, eventId);
  if (current?.readOnly) throw new Error(NEWER);
  if (!current || current.revision !== revision) throw new Error(CHANGED_ELSEWHERE);
  return current;
}

export function saveExhibition(
  vaultRoot: string,
  eventId: string,
  details: ExhibitionDetails,
  expectedRevision: string,
): StoredExhibition {
  const filePath = exhibitionPath(vaultRoot, eventId);
  const current = readUnchanged(filePath, eventId, expectedRevision);
  return write(vaultRoot, filePath, eventId, payloadFrom(eventId, details, current.raw));
}

/** Removes the record only. Attached files and photos stay as they are. */
export function deleteExhibition(
  vaultRoot: string,
  eventId: string,
  expectedRevision: string,
): void {
  const filePath = exhibitionPath(vaultRoot, eventId);
  readUnchanged(filePath, eventId, expectedRevision);
  fs.unlinkSync(filePath);
}
