import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { VisibleWork } from './labels';

/** Pictures, manifests and reports never go into the repository. */
export function assertOutsideRepository(target: string): void {
  const repository = fileURLToPath(new URL('../..', import.meta.url));
  const inside = path.relative(repository, path.resolve(target));
  if (inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside)) {
    throw new Error(`The dataset must be written outside the repository, not to ${target}.`);
  }
}

/** The originals' manifest may sit beside the folder or inside it. */
export function findManifest(ref: string): string {
  const beside = path.join(ref, 'manifest.jsonl');
  const inside = path.join(ref, 'originals', 'manifest.jsonl');
  return !fs.existsSync(beside) && fs.existsSync(inside) ? inside : beside;
}

/**
 * Reads the local originals and the optional real installation views. Field names in the manifests
 * are read loosely; a licence that cannot be established leaves the picture out, with the reason.
 */

export interface Source {
  filePath: string;
  sha256: string;
  /** The manifest entry as written, for the local attribution record. */
  entry: Record<string, unknown>;
}

export interface RealView extends Source {
  showId: string | null;
  roomId: string | null;
  works: VisibleWork[];
}

export interface Skipped {
  file: string;
  reason: string;
}

const PICTURE = /\.(jpe?g|png|tiff?|webp)$/i;
const FREE_LICENCE = /\b(cc0|public[ -]domain)\b/i;
const VIEW_LICENCE = /^(cc0|public domain|pdm|cc[ -]by([ -]sa)?)([ -]\d(\.\d)?)?$/i;
const LATEST_DEATH_YEAR = 1956;

export function readEntries(manifest: string): Record<string, unknown>[] {
  if (!fs.existsSync(manifest)) return [];
  return fs
    .readFileSync(manifest, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

export function pictures(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((name) => PICTURE.test(name) && fs.statSync(path.join(directory, name)).isFile())
    .sort();
}

export const hashOf =(file: string): string =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The entry recording this file: by checksum, else by any value naming the file. */
function entryFor(
  entries: readonly Record<string, unknown>[],
  name: string,
  sha256: string,
): Record<string, unknown> | null {
  const values = (entry: Record<string, unknown>): string[] =>
    Object.values(entry).filter((value): value is string => typeof value === 'string');
  return (
    entries.find((entry) => values(entry).some((value) => value.toLowerCase() === sha256)) ??
    entries.find((entry) => values(entry).some((value) => path.basename(value) === name)) ??
    null
  );
}

const licenceOf = (entry: Record<string, unknown>): string | null => {
  const value = entry.license ?? entry.licence ?? entry.share_license_status ?? entry.rights;
  return typeof value === 'string' ? value.trim() : null;
};

export function readOriginals(
  directory: string,
  manifest: string,
): { sources: Source[]; skipped: Skipped[] } {
  const entries = readEntries(manifest);
  const sources: Source[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  for (const name of pictures(directory)) {
    const filePath = path.join(directory, name);
    const sha256 = hashOf(filePath);
    const entry = entryFor(entries, path.basename(name), sha256);
    const stated = entry ? (licenceOf(entry) ?? Object.values(entry).join(' ')) : '';
    if (!entry) skipped.push({ file: name, reason: 'Not in the manifest' });
    else if (!FREE_LICENCE.test(stated)) {
      skipped.push({ file: name, reason: 'No CC0 or public domain licence recorded' });
    } else if (seen.has(sha256)) {
      skipped.push({ file: name, reason: 'Same bytes as another original' });
    } else {
      seen.add(sha256);
      sources.push({ filePath, sha256, entry });
    }
  }
  return { sources, skipped };
}

function viewProblem(entry: Record<string, unknown>): string | null {
  const licence = licenceOf(entry);
  if (!licence || !VIEW_LICENCE.test(licence)) return 'Licence missing or not allowed';
  const died = [
    entry.artist_death_year ?? entry.artist_died ?? entry.death_year ?? entry.artist_death,
  ].flat();
  const early = (year: unknown): boolean =>
    /^\d{4}$/.test(String(year)) && Number(year) <= LATEST_DEATH_YEAR;
  if (died.length === 0 || !died.every(early)) {
    return `Artist death year missing or after ${LATEST_DEATH_YEAR}`;
  }
  const visitors = entry.recognisable_visitors ?? entry.recognizable_visitors;
  return visitors === false ? null : 'Not recorded as free of recognisable visitors';
}

/** A view as found, whether or not it may be used. */
export interface ListedView extends Omit<RealView, 'entry'> {
  file: string;
  entry: Record<string, unknown> | null;
  /** Why it may not be used, or null. */
  problem: string | null;
}

export function listViews(directory: string, manifest: string): ListedView[] {
  const entries = readEntries(manifest);
  const id = (value: unknown): string | null =>
    typeof value === 'string' && /^[\w-]+$/.test(value) ? value : null;
  return pictures(directory).map((name) => {
    const filePath = path.join(directory, name);
    const sha256 = hashOf(filePath);
    const entry = entryFor(entries, path.basename(name), sha256);
    return {
      file: name,
      filePath,
      sha256,
      entry,
      problem: entry ? viewProblem(entry) : 'Not in the manifest',
      showId: id(entry?.show_id),
      roomId: id(entry?.room_id),
      works: Array.isArray(entry?.works) ? (entry.works as VisibleWork[]) : [],
    };
  });
}

export function readRealViews(
  directory: string,
  manifest: string,
): { views: RealView[]; skipped: Skipped[] } {
  const views: RealView[] = [];
  const skipped: Skipped[] = [];
  for (const { file, problem, entry, ...view } of listViews(directory, manifest)) {
    if (!entry || problem) skipped.push({ file, reason: problem ?? 'Not in the manifest' });
    else views.push({ ...view, entry });
  }
  return { views, skipped };
}
