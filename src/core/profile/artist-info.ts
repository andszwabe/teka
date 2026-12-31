import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ARTIST_INFO_SCHEMA_VERSION, emptyArtistInfo,
  type ArtistGallery, type ArtistInfo, type ArtistLink, type LocalizedText,
} from '../../shared/artist-info';
import { normalizeBirthDate, normalizeRepresentedGalleries } from '../../shared/profile';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';

type Json = Record<string, unknown>;

const UNREADABLE =
  'TEKA could not read your artist profile, so it changed nothing. ' +
  'Wait for your sync app to finish, or restore the file "artist.json" from a backup, then try again.';
const CHANGED_ELSEWHERE =
  'Your artist profile changed outside this window, so TEKA did not save over it. ' +
  'Copy anything you want to keep, choose Cancel, then edit again.';

export function artistInfoPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'artist.json');
}

const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const line = (v: unknown): string =>
  typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
const block = (v: unknown): string =>
  typeof v === 'string' ? v.normalize('NFC').replace(/\r\n?/g, '\n').trim() : '';

function localized(v: unknown): LocalizedText {
  const out: LocalizedText = {};
  for (const [language, text] of Object.entries(asObject(v))) {
    if (block(text)) out[language] = block(text);
  }
  return out;
}

/** An entry keeps its id; one without, or with a repeated one, gets a new one. */
function withIds<T extends { id: string }>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.map((entry) => {
    const id = entry.id && !seen.has(entry.id) ? entry.id : crypto.randomUUID();
    seen.add(id);
    return { ...entry, id };
  });
}

export function normalizeArtistInfo(input: unknown): ArtistInfo {
  const src = asObject(input);
  const priv = asObject(src.private);
  const portrait = asObject(src.portrait);
  const galleries = withIds(
    (Array.isArray(src.galleries) ? src.galleries : []).map(asObject).map((g): ArtistGallery => ({
      id: line(g.id), name: line(g.name), website: line(g.website),
      instagram: line(g.instagram), email: line(g.email),
    })),
  );
  const links = withIds(
    (Array.isArray(src.links) ? src.links : []).map(asObject).map((l): ArtistLink => ({
      id: line(l.id), kind: line(l.kind) || 'other', label: line(l.label), value: line(l.value),
    })),
  );
  const primary = line(src.primaryGalleryId);
  return {
    name: line(src.name),
    city: line(src.city),
    shortBio: localized(src.shortBio),
    longBio: localized(src.longBio),
    statement: localized(src.statement),
    portrait:
      typeof portrait.relativePath === 'string' && portrait.relativePath.trim()
        ? {
            relativePath: portrait.relativePath.normalize('NFC').replace(/\\/g, '/').trim(),
            imageDataHash: line(portrait.imageDataHash) || null,
          }
        : null,
    galleries,
    primaryGalleryId: galleries.some((g) => g.id === primary) ? primary : null,
    links,
    private: { birthDate: line(priv.birthDate), phone: line(priv.phone) },
  };
}

/** The stored file's text, or null when there is none. Throws when it is there but cannot be read. */
function readRaw(vaultRoot: string): { raw: Json; revision: string } | null {
  let text: string;
  try {
    text = fs.readFileSync(artistInfoPath(vaultRoot), 'utf8');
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
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(UNREADABLE);
  return { raw: parsed as Json, revision: crypto.createHash('sha256').update(text).digest('hex') };
}

export function readArtistInfo(vaultRoot: string): { info: ArtistInfo; revision: string } | null {
  const stored = readRaw(vaultRoot);
  return stored ? { info: normalizeArtistInfo(stored.raw), revision: stored.revision } : null;
}

/** Fields written by a newer TEKA stay on the entry they belong to. */
function keepUnknown<T extends { id: string }>(entries: T[], before: unknown): Json[] {
  const old = new Map(
    (Array.isArray(before) ? before : []).map(asObject).map((e) => [line(e.id), e] as const),
  );
  return entries.map((entry) => ({ ...old.get(entry.id), ...entry }));
}

/**
 * Writes the profile atomically. Refuses when the file is unreadable, or when `expectedRevision` is given
 * and the file is no longer the one the caller read.
 */
export function writeArtistInfo(
  vaultRoot: string,
  input: ArtistInfo,
  expectedRevision?: string,
): { info: ArtistInfo; revision: string } {
  const stored = readRaw(vaultRoot);
  if (expectedRevision !== undefined && expectedRevision !== (stored?.revision ?? '')) {
    throw new Error(CHANGED_ELSEWHERE);
  }
  const info = normalizeArtistInfo(input);
  if (info.galleries.some((g) => !g.name)) throw new Error('Give every gallery a name, or remove it.');
  if (info.links.some((l) => !l.value)) throw new Error('Fill in every link, or remove the empty one.');
  if (info.private.birthDate && !normalizeBirthDate(info.private.birthDate)) {
    throw new Error('Enter the birth date as year-month-day, for example 1924-01-28.');
  }
  const raw = stored?.raw ?? {};
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 0;
  const payload = {
    ...raw,
    ...info,
    schemaVersion: Math.max(version, ARTIST_INFO_SCHEMA_VERSION),
    portrait: info.portrait ? { ...asObject(raw.portrait), ...info.portrait } : null,
    private: { ...asObject(raw.private), ...info.private },
    galleries: keepUnknown(info.galleries, raw.galleries),
    links: keepUnknown(info.links, raw.links),
  };
  const target = artistInfoPath(vaultRoot);
  ensureDirInVault(vaultRoot, path.dirname(target));
  writeJsonAtomic(target, payload, { createDir: false });
  return readArtistInfo(vaultRoot)!;
}

const galleryKey = (name: string): string => name.toLowerCase();

/**
 * Applies a flat list of gallery names (the older form) to the structured entries: a gallery that is
 * still named keeps its id and details. The same name always gets the same id.
 */
export function galleriesFromNames(names: unknown, existing: ArtistGallery[] = []): ArtistGallery[] {
  const byName = new Map(existing.map((g) => [galleryKey(g.name), g] as const));
  return normalizeRepresentedGalleries(names).map(
    (name) =>
      byName.get(galleryKey(name)) ?? {
        id: `gallery-${crypto.createHash('sha1').update(galleryKey(name)).digest('hex').slice(0, 12)}`,
        name,
        website: '',
        instagram: '',
        email: '',
      },
  );
}

/** What a vault without `artist.json` already knows about its artist. Nothing is written by asking. */
export function artistInfoFromProfile(legacy: { artistName?: string; representedGalleries?: string[] }): ArtistInfo {
  return {
    ...emptyArtistInfo(),
    name: line(legacy.artistName),
    galleries: galleriesFromNames(legacy.representedGalleries),
  };
}
