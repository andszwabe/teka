import path from 'node:path';
import { canServeAsShotCover } from '../../shared/shot-cover';
import type { DualLayerMetadata, FileRecord } from '../../shared/types';
import type { OpsDb } from '../db/ops-db';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { driveConflictMarker } from '../naming/patterns';
import { ensureDirInVault } from './root-guard';
import { readJsonObjectForUpdate } from './vault-id';

/**
 * `<vault>/.teka/presentation.json`: how the artist arranged the shots — which photo presents a shot
 * and in what order shots are shown (docs/71). Neither is written into a photo or kept in the index.
 *
 * An entry belongs to a photo, not to a shot, a path or a name: it is found again by the photo's
 * `xmpMM:DocumentID`, or by its content hash while the photo (or the entry) has no id. A shot's cover
 * and order are those of the photos now in it, so renames and moves need no bookkeeping.
 */
export const PRESENTATION_SCHEMA_VERSION = 1;

export interface PhotoPresentation {
  documentId: string | null;
  contentHash: string | null;
  /** Vault-relative path when written. For readers, and to tell identical photos apart; never identity. */
  file: string;
  /** Display position of the photo's shot. `null`: deliberately none, so a legacy tag is not used. */
  order?: number | null;
  /** Set on the photo chosen as its shot's cover; the latest choice in a shot wins. */
  coverChosenAt?: string;
}

export function presentationPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'presentation.json');
}

const isOrder = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

function parsePhotos(raw: unknown): PhotoPresentation[] {
  if (!Array.isArray(raw)) return [];
  const photos: PhotoPresentation[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { documentId, contentHash, file, order, coverChosenAt, ...unknownKeys } = item as Record<
      string,
      unknown
    >;
    const photo: PhotoPresentation = {
      ...unknownKeys,
      documentId: typeof documentId === 'string' && documentId ? documentId : null,
      contentHash: typeof contentHash === 'string' && contentHash ? contentHash : null,
      file: typeof file === 'string' ? file : '',
      ...(order === null || isOrder(order) ? { order } : {}),
      ...(typeof coverChosenAt === 'string' && coverChosenAt ? { coverChosenAt } : {}),
    };
    if (photo.documentId || photo.contentHash) photos.push(photo);
  }
  return photos;
}

/** A missing file holds no choices. A damaged one is reported and ignored, so browsing still works. */
export function readPresentation(vaultRoot: string): PhotoPresentation[] {
  try {
    return parsePhotos(readJson<{ photos?: unknown }>(presentationPath(vaultRoot))?.photos);
  } catch (err) {
    console.warn('[TEKA] Saved covers and shot order are not shown:', err);
    return [];
  }
}

/** Reads the file again before changing it, so choices synced from another machine are kept. */
function updatePresentation(
  vaultRoot: string,
  change: (photos: PhotoPresentation[]) => void,
): void {
  const filePath = presentationPath(vaultRoot);
  const current = readJsonObjectForUpdate(filePath);
  const version = current.schemaVersion;
  if (typeof version === 'number' && version > PRESENTATION_SCHEMA_VERSION) {
    throw new Error(`${filePath} was written by a newer version of TEKA and was not changed.`);
  }
  const photos = parsePhotos(current.photos);
  const before = JSON.stringify(photos);
  change(photos);
  const kept = photos.filter((p) => p.order !== undefined || p.coverChosenAt !== undefined);
  if (JSON.stringify(kept) === before) return;
  kept.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(
    filePath,
    { ...current, schemaVersion: PRESENTATION_SCHEMA_VERSION, photos: kept },
    { createDir: false },
  );
}

/** Camera RAW has no image hash; its bytes never change, so the head/tail sample identifies it. */
function contentHashOf(file: FileRecord): string | null {
  return file.imageDataHash ?? (file.headTailHash ? `sample:${file.headTailHash}` : null);
}

const hasIdentity = (file: FileRecord): boolean =>
  Boolean(file.xmpDocId) || contentHashOf(file) !== null;

type Key = 'documentId' | 'contentHash';
type Rule = [key: Key, accepts: (photo: PhotoPresentation, file: FileRecord) => boolean];

const sameHash = (photo: PhotoPresentation, file: FileRecord): boolean =>
  photo.contentHash !== null && photo.contentHash === contentHashOf(file);
const samePath = (photo: PhotoPresentation, file: FileRecord): boolean =>
  photo.file === file.relativeNfcPath;
/** Two photos with different ids are different photos, even when their content is identical. */
const idMissing = (photo: PhotoPresentation, file: FileRecord): boolean =>
  !photo.documentId || !file.xmpDocId;

/** Strongest first. Every entry tries one rule before any entry tries the next. */
const MATCH_RULES: readonly Rule[] = [
  ['documentId', (p, f) => sameHash(p, f) && samePath(p, f)],
  ['documentId', sameHash],
  ['documentId', samePath],
  ['documentId', () => true],
  ['contentHash', (p, f) => idMissing(p, f) && samePath(p, f)],
  ['contentHash', idMissing],
];

/** Finds each entry's photo among `files`; one photo answers for at most one entry. */
function matchPhotos(
  photos: readonly PhotoPresentation[],
  files: readonly FileRecord[],
): Map<PhotoPresentation, FileRecord> {
  const matched = new Map<PhotoPresentation, FileRecord>();
  if (photos.length === 0) return matched;

  const byPath = files
    .filter(canServeAsShotCover)
    .sort((a, b) => (a.relativeNfcPath < b.relativeNfcPath ? -1 : 1));
  const conflictCopies = new Set(
    byPath.filter((file) => driveConflictMarker(file.fileNameNfc) !== null),
  );
  // A sync-conflict copy answers only when no other photo does.
  const candidates = [...byPath.filter((file) => !conflictCopies.has(file)), ...conflictCopies];
  const index: Record<Key, Map<string, FileRecord[]>> = {
    documentId: new Map(),
    contentHash: new Map(),
  };
  const add = (key: Key, value: string | null, file: FileRecord): void => {
    if (!value) return;
    const list = index[key].get(value);
    if (list) list.push(file);
    else index[key].set(value, [file]);
  };
  for (const file of candidates) {
    add('documentId', file.xmpDocId, file);
    add('contentHash', contentHashOf(file), file);
  }

  const claimed = new Set<string>();
  for (const [key, accepts] of MATCH_RULES) {
    for (const photo of photos) {
      const value = photo[key];
      if (!value || matched.has(photo)) continue;
      const file = index[key]
        .get(value)
        ?.find((candidate) => !claimed.has(candidate.fileId) && accepts(photo, candidate));
      if (!file) continue;
      matched.set(photo, file);
      claimed.add(file.fileId);
    }
  }
  return matched;
}

function identify(photo: PhotoPresentation, file: FileRecord): void {
  photo.documentId = file.xmpDocId || photo.documentId;
  photo.contentHash = contentHashOf(file) ?? photo.contentHash;
  photo.file = file.relativeNfcPath;
}

/**
 * Keeps entries findable while photos change under TEKA's eyes: a photo that has just received its id,
 * or was retouched in place, takes its entry along. An entry whose photo is simply absent is left alone
 * — the photo may still be syncing. Returns whether anything changed.
 */
function followPhotos(
  photos: readonly PhotoPresentation[],
  before: readonly FileRecord[],
  after: readonly FileRecord[],
): boolean {
  const matched = matchPhotos(photos, after);
  let changed = false;

  for (const [photo, file] of matched) {
    if (!samePath(photo, file)) continue;
    const previous = JSON.stringify(photo);
    identify(photo, file);
    if (JSON.stringify(photo) !== previous) changed = true;
  }

  if (matched.size < photos.length) {
    const claimed = new Set([...matched.values()].map((file) => file.fileId));
    const byId = new Map(after.map((file) => [file.fileId, file]));
    const byPath = new Map(after.map((file) => [file.canonicalNfcPath, file]));
    for (const [photo, old] of matchPhotos(photos, before)) {
      if (matched.has(photo)) continue;
      const file = byId.get(old.fileId) ?? byPath.get(old.canonicalNfcPath);
      if (!file || claimed.has(file.fileId) || !hasIdentity(file)) continue;
      claimed.add(file.fileId);
      // Whatever the replaced content was known by no longer describes this photo.
      photo.documentId = null;
      identify(photo, file);
      changed = true;
    }
  }
  return changed;
}

/** `XMP-teka:StackOrder`, written into photos before this file existed. Read, never written. */
function legacyOrder(file: FileRecord): number | null {
  if (!file.metadataJson?.includes('"stackOrder"')) return null;
  try {
    const { stackOrder } = JSON.parse(file.metadataJson) as Partial<DualLayerMetadata>;
    return isOrder(stackOrder) ? stackOrder : null;
  } catch {
    return null;
  }
}

const lowest = (orders: ReadonlyArray<number | null>): number | null => {
  const set = orders.filter((order): order is number => order !== null);
  return set.length > 0 ? Math.min(...set) : null;
};

export interface ShotPresentation {
  /** Display order of every file's shot, by file id. */
  orderByFileId: Map<string, number | null>;
  coverByShotKey: Map<string, string>;
}

function resolveShots(
  photos: readonly PhotoPresentation[],
  files: readonly FileRecord[],
): ShotPresentation {
  const entryByFileId = new Map(
    [...matchPhotos(photos, files)].map(([photo, file]) => [file.fileId, photo]),
  );
  const orderByFileId = new Map<string, number | null>();
  const coverByShotKey = new Map<string, string>();
  const filesByShotKey = new Map<string, FileRecord[]>();
  for (const file of files) {
    const shotFiles = filesByShotKey.get(file.shotKey);
    if (shotFiles) shotFiles.push(file);
    else filesByShotKey.set(file.shotKey, [file]);
  }
  for (const [shotKey, shotFiles] of filesByShotKey) {
    const orders: Array<number | null> = [];
    let coverChosenAt = '';
    for (const file of shotFiles) {
      const entry = entryByFileId.get(file.fileId);
      if (entry?.order !== undefined) orders.push(entry.order);
      if (entry?.coverChosenAt && entry.coverChosenAt > coverChosenAt) {
        coverChosenAt = entry.coverChosenAt;
        coverByShotKey.set(shotKey, file.fileId);
      }
    }
    const order = lowest(orders.length > 0 ? orders : shotFiles.map(legacyOrder));
    for (const file of shotFiles) orderByFileId.set(file.fileId, order);
  }
  return { orderByFileId, coverByShotKey };
}

/**
 * The cover and order of every shot in `files`. `before` is the previous state of the same files, used
 * to follow photos that changed since; the file is written only when an entry's identity did change.
 */
export function loadShotPresentation(
  vaultRoot: string,
  before: readonly FileRecord[],
  files: readonly FileRecord[],
  /** False for a linked vault: entries follow changed photos in memory only. */
  persist = true,
): ShotPresentation {
  const photos = readPresentation(vaultRoot);
  if (photos.length > 0 && followPhotos(photos, before, files) && persist) {
    try {
      updatePresentation(vaultRoot, (current) => void followPhotos(current, before, files));
    } catch (err) {
      console.warn('[TEKA] Covers and shot order could not follow changed photos:', err);
    }
  }
  return resolveShots(photos, files);
}

type EntryAccess = {
  find: (file: FileRecord) => PhotoPresentation | undefined;
  ensure: (file: FileRecord) => PhotoPresentation;
};

function updateEntries(
  vaultRoot: string,
  allFiles: readonly FileRecord[],
  change: (entries: EntryAccess) => void,
): void {
  updatePresentation(vaultRoot, (photos) => {
    const byFileId = new Map(
      [...matchPhotos(photos, allFiles)].map(([photo, file]) => [file.fileId, photo]),
    );
    change({
      find: (file) => byFileId.get(file.fileId),
      ensure: (file) => {
        let photo = byFileId.get(file.fileId);
        if (!photo) {
          photo = { documentId: null, contentHash: null, file: '' };
          photos.push(photo);
          byFileId.set(file.fileId, photo);
        }
        identify(photo, file);
        return photo;
      },
    });
  });
}

/** Makes `cover` present the shot made of `shotFiles`; `null` restores the automatic pick. */
export function saveShotCover(
  vaultRoot: string,
  allFiles: readonly FileRecord[],
  shotFiles: readonly FileRecord[],
  cover: FileRecord | null,
): void {
  if (cover && !hasIdentity(cover)) {
    throw new Error(
      `${cover.fileNameNfc} cannot be remembered as a cover until it is available on this computer.`,
    );
  }
  updateEntries(vaultRoot, allFiles, ({ find, ensure }) => {
    for (const file of shotFiles) delete find(file)?.coverChosenAt;
    if (cover) ensure(cover).coverChosenAt = new Date().toISOString();
  });
}

/** Saves the display position of each listed shot in one write; `null` clears it. */
export function saveShotOrders(
  vaultRoot: string,
  allFiles: readonly FileRecord[],
  shots: ReadonlyArray<{ files: readonly FileRecord[]; order: number | null }>,
): void {
  const planned = shots.map(({ files, order }) => {
    const images = files.filter(canServeAsShotCover);
    const identified = images.filter(hasIdentity);
    if (order !== null && images.length > 0 && identified.length === 0) {
      throw new Error(
        `The position of ${images[0].fileNameNfc} cannot be remembered until it is available on this computer.`,
      );
    }
    return { identified, order, hidesLegacy: images.some((file) => legacyOrder(file) !== null) };
  });
  updateEntries(vaultRoot, allFiles, ({ find, ensure }) => {
    for (const { identified, order, hidesLegacy } of planned) {
      for (const file of identified) {
        if (order !== null || hidesLegacy) ensure(file).order = order;
        else delete find(file)?.order;
      }
    }
  });
}

/** Cover choices found in the `shot_covers` table of an index older than schema 19. */
export interface RetiredShotCover {
  file: FileRecord;
  chosenAtMs: number;
  /** Sibling files in the same shot from the old index, so a cover on another photo of the shot still counts. */
  shotFiles?: readonly FileRecord[];
}

const RETIRED_COVERS_META_KEY = 'retired_shot_covers_carried_at';

function isRetiredCoversDone(ops?: OpsDb): boolean {
  if (!ops) return false;
  return ops.db.prepare('SELECT 1 FROM ops_meta WHERE key = ?').get(RETIRED_COVERS_META_KEY) !== undefined;
}

function markRetiredCoversDone(ops?: OpsDb): void {
  if (!ops) return;
  ops.db
    .prepare('INSERT OR REPLACE INTO ops_meta (key, value) VALUES (?, ?)')
    .run(RETIRED_COVERS_META_KEY, new Date().toISOString());
}

/**
 * One-time carry-over: merges legacy cover choices into `presentation.json` for shots that have no
 * cover yet, without overwriting existing covers or unrelated entries. Marks completion in `ops_meta`
 * only after a successful read and merge, so a damaged or newer file leaves it to be retried.
 */
export function carryRetiredShotCovers(
  vaultRoot: string,
  covers: readonly RetiredShotCover[],
  ops?: OpsDb,
): void {
  const known = covers.filter(({ file }) => hasIdentity(file));
  if (known.length === 0 || isRetiredCoversDone(ops)) return;

  const allShotFiles = new Map<string, FileRecord>();
  for (const cover of known) {
    allShotFiles.set(cover.file.fileId, cover.file);
    for (const sibling of cover.shotFiles ?? []) {
      allShotFiles.set(sibling.fileId, sibling);
    }
  }

  updatePresentation(vaultRoot, (photos) => {
    const byFileId = new Map(
      [...matchPhotos(photos, [...allShotFiles.values()])].map(([photo, file]) => [file.fileId, photo]),
    );
    const coveredShots = new Set<string>();
    for (const [fileId, photo] of byFileId) {
      if (photo.coverChosenAt !== undefined) {
        coveredShots.add(allShotFiles.get(fileId)!.shotKey);
      }
    }
    for (const { file, chosenAtMs } of known) {
      if (coveredShots.has(file.shotKey)) continue;
      const existing = byFileId.get(file.fileId);
      if (existing) {
        existing.coverChosenAt = new Date(chosenAtMs).toISOString();
      } else {
        const photo: PhotoPresentation = { documentId: null, contentHash: null, file: '' };
        identify(photo, file);
        photo.coverChosenAt = new Date(chosenAtMs).toISOString();
        photos.push(photo);
        byFileId.set(file.fileId, photo);
      }
      coveredShots.add(file.shotKey);
    }
  });
  markRetiredCoversDone(ops);
}

/**
 * Extracts saved cover and order entries for the given files, keyed by `fileId`.
 * Reads `presentation.json` without modifying the source vault.
 */
export function extractPresentationForFiles(
  vaultRoot: string,
  files: readonly FileRecord[],
): Map<string, PhotoPresentation> {
  const result = new Map<string, PhotoPresentation>();
  if (files.length === 0) return result;
  const photos = readPresentation(vaultRoot);
  if (photos.length === 0) return result;
  const matched = matchPhotos(photos, files);
  for (const [photo, file] of matched) {
    if (photo.order !== undefined || photo.coverChosenAt !== undefined) {
      result.set(file.fileId, { ...photo });
    }
  }
  return result;
}

/**
 * Idempotently merges transferred cover and order entries into a destination vault's
 * `presentation.json`. Existing destination choices are never overwritten; only missing fields
 * are filled and unknown entries/keys are preserved.
 */
export function mergeTransferredPresentation(
  vaultRoot: string,
  incoming: readonly PhotoPresentation[],
): boolean {
  const usable = incoming.filter(
    (entry) =>
      (entry.order !== undefined || entry.coverChosenAt !== undefined) &&
      Boolean(entry.documentId || entry.contentHash),
  );
  if (usable.length === 0) return false;

  let changed = false;
  updatePresentation(vaultRoot, (photos) => {
    for (const item of usable) {
      const existing = photos.find((candidate) => {
        if (item.documentId && candidate.documentId) {
          return candidate.documentId === item.documentId;
        }
        if (item.contentHash && candidate.contentHash && (!item.documentId || !candidate.documentId)) {
          return candidate.contentHash === item.contentHash;
        }
        return item.file !== '' && candidate.file === item.file;
      });
      if (existing) {
        if (existing.order === undefined && item.order !== undefined) {
          existing.order = item.order;
          changed = true;
        }
        if (existing.coverChosenAt === undefined && item.coverChosenAt !== undefined) {
          existing.coverChosenAt = item.coverChosenAt;
          changed = true;
        }
        if (!existing.documentId && item.documentId) {
          existing.documentId = item.documentId;
          changed = true;
        }
        if (!existing.contentHash && item.contentHash) {
          existing.contentHash = item.contentHash;
          changed = true;
        }
      } else {
        const next: PhotoPresentation = {
          documentId: item.documentId,
          contentHash: item.contentHash,
          file: item.file,
          ...(item.order !== undefined ? { order: item.order } : {}),
          ...(item.coverChosenAt !== undefined ? { coverChosenAt: item.coverChosenAt } : {}),
        };
        photos.push(next);
        changed = true;
      }
    }
  });
  return changed;
}
