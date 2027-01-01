import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  GALLERIST_SCHEMA_VERSION,
  type ArtistVaultLink,
  type GalleristInfo,
} from '../../shared/gallerist';
import { isObject, isRecordId, type Json } from '../entities/record-file';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';
import { isVaultId } from '../vault/vault-id';

const UNREADABLE =
  'TEKA could not read your gallery details, so it changed nothing. ' +
  'Wait for your sync app to finish, or restore the file "gallerist.json" from a backup, then try again.';
const CHANGED_ELSEWHERE =
  'Your gallery details changed somewhere else, so TEKA did not save over them. Open Gallery again, then make your change.';
const NOT_UNDERSTOOD = 'TEKA could not understand those gallery details, so nothing was changed.';

export function galleristPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'gallerist.json');
}

const line = (v: unknown): string =>
  typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '';

const isLink = (v: unknown): v is Json & ArtistVaultLink =>
  isObject(v) &&
  typeof v.personId === 'string' &&
  isRecordId('per', v.personId) &&
  typeof v.vaultId === 'string' &&
  isVaultId(v.vaultId);

const linkKey = (link: ArtistVaultLink): string => `${link.personId} ${link.vaultId}`;

/** Only ids and the position: anything else a caller adds, a folder path included, is dropped. */
function normalize(raw: Json): GalleristInfo {
  const links = (Array.isArray(raw.artistVaults) ? raw.artistVaults : []).filter(isLink);
  const unique = new Map(
    links.map(({ personId, vaultId }) => [linkKey({ personId, vaultId }), { personId, vaultId }]),
  );
  const galleryId = line(raw.galleryId);
  return {
    galleryId: isRecordId('ven', galleryId) ? galleryId : null,
    position: line(raw.position),
    artistVaults: [...unique.values()],
  };
}

function readRaw(vaultRoot: string): { raw: Json; revision: string } | null {
  let text: string;
  try {
    text = fs.readFileSync(galleristPath(vaultRoot), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(UNREADABLE, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(UNREADABLE, { cause: err });
  }
  if (!isObject(parsed)) throw new Error(UNREADABLE);
  return { raw: parsed, revision: crypto.createHash('sha256').update(text).digest('hex') };
}

export function readGalleristInfo(vaultRoot: string): { info: GalleristInfo; revision: string } {
  const stored = readRaw(vaultRoot);
  return { info: normalize(stored?.raw ?? {}), revision: stored?.revision ?? '' };
}

/** Writes atomically, only over the version the caller read. Fields of a newer TEKA are kept. */
export function writeGalleristInfo(
  vaultRoot: string,
  input: GalleristInfo,
  expectedRevision: string,
): { info: GalleristInfo; revision: string } {
  const stored = readRaw(vaultRoot);
  if (expectedRevision !== (stored?.revision ?? '')) throw new Error(CHANGED_ELSEWHERE);
  if (
    !isObject(input) ||
    !Array.isArray(input.artistVaults) ||
    !input.artistVaults.every(isLink) ||
    (input.galleryId !== null && !isRecordId('ven', input.galleryId))
  ) {
    throw new Error(NOT_UNDERSTOOD);
  }
  const info = normalize(input as unknown as Json);
  const raw = stored?.raw ?? {};
  const before = new Map(
    (Array.isArray(raw.artistVaults) ? raw.artistVaults : [])
      .filter(isLink)
      .map((link) => [linkKey(link), link]),
  );
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 0;
  const target = galleristPath(vaultRoot);
  ensureDirInVault(vaultRoot, path.dirname(target));
  writeJsonAtomic(
    target,
    {
      ...raw,
      ...info,
      artistVaults: info.artistVaults.map((link) => ({ ...before.get(linkKey(link)), ...link })),
      schemaVersion: Math.max(version, GALLERIST_SCHEMA_VERSION),
    },
    { createDir: false },
  );
  return readGalleristInfo(vaultRoot);
}
