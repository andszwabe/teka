import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import {
  assertOutsideRepository,
  findManifest,
  hashOf,
  pictures,
  readEntries,
} from './sources';

/**
 * Adds CC0 originals from the Cleveland Museum of Art's open-access collection until each artwork
 * type has its share. Only public collection data is asked for; nothing about this computer or its
 * owner is sent. Running it again adds only what is still missing.
 */

export const TOPUP_TYPES = ['Print', 'Drawing', 'Photograph', 'Textile', 'Sculpture'] as const;

const API = 'https://openaccess-api.clevelandart.org/api/artworks/';
const SOURCE = 'cleveland-open-access';
const PAGE = 100;
const LARGEST_BYTES = 30 * 1024 * 1024;

type Json = Record<string, unknown>;

export interface TopUpOptions {
  originals: string;
  manifest: string;
  perType?: number;
  /** Pause before every request. */
  pauseMs?: number;
  fetch?: typeof fetch;
}

export interface TopUpResult {
  added: Record<string, number>;
  /** Pictures of each type that this script has put in the manifest, this run and earlier. */
  held: Record<string, number>;
  /** Types that ran out of records before their share was reached. */
  short: string[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** The picture to take, only when the record is plainly CC0 and the picture is the museum's own. */
export function imageOf(record: Json): string | null {
  if (record.share_license_status !== 'CC0' || text(record.copyright)) return null;
  if (!Number.isSafeInteger(record.id)) return null;
  const images = record.images as { web?: { url?: unknown } } | undefined;
  const url = text(images?.web?.url);
  if (!URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && hostname.endsWith('.clevelandart.org') ? url : null;
}

/** Every value by which an earlier manifest entry might already name a record. */
function knownValues(entries: readonly Json[]): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      Object.values(entry)
        .filter((value) => typeof value === 'string' || typeof value === 'number')
        .map((value) => String(value).toLowerCase()),
    ),
  );
}

export async function topUp(options: TopUpOptions): Promise<TopUpResult> {
  const { originals, manifest, perType = 12, pauseMs = 1000 } = options;
  const request = options.fetch ?? fetch;
  assertOutsideRepository(originals);
  assertOutsideRepository(manifest);
  fs.mkdirSync(originals, { recursive: true });

  const get = async (url: string): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    return request(url, {
      headers: { 'User-Agent': 'open-access-dataset-script' },
      signal: AbortSignal.timeout(60000),
    });
  };

  const entries = readEntries(manifest);
  const known = knownValues(entries);
  const hashes = new Set(pictures(originals).map((name) => hashOf(path.join(originals, name))));
  const result: TopUpResult = { added: {}, held: {}, short: [] };

  for (const type of TOPUP_TYPES) {
    let held = entries.filter((e) => e.source === SOURCE && e.artwork_type === type).length;
    let added = 0;
    for (let skip = 0; held < perType; skip += PAGE) {
      const query = new URLSearchParams({
        cc0: '1',
        has_image: '1',
        type,
        limit: String(PAGE),
        skip: String(skip),
      });
      const page = await get(`${API}?${query.toString()}`);
      if (!page.ok) throw new Error(`The museum's service answered ${page.status}. Try again later.`);
      const records = ((await page.json()) as { data?: Json[] }).data ?? [];
      for (const record of records) {
        if (held >= perType) break;
        const url = imageOf(record);
        if (!url || record.type !== type) continue;
        const names = [record.id, record.accession_number, record.url, url]
          .filter((value) => value !== undefined && value !== null && value !== '')
          .map((value) => String(value).toLowerCase());
        // A bare number can be any field of an older entry; skipping one record too many is harmless.
        if (names.some((name) => known.has(name))) continue;
        const response = await get(url);
        if (!response.ok) continue;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > LARGEST_BYTES) continue;
        const format = await sharp(bytes)
          .metadata()
          .then((meta) => meta.format)
          .catch(() => null);
        if (format !== 'jpeg') continue;
        const file = `cma-${record.id as number}.jpg`;
        const target = path.join(originals, file);
        fs.writeFileSync(target, bytes);
        const sha256 = hashOf(target);
        if (hashes.has(sha256)) {
          // A picture already here under this very name is left from an interrupted run: list it.
          const elsewhere = pictures(originals).some(
            (name) => name !== file && hashOf(path.join(originals, name)) === sha256,
          );
          if (elsewhere) {
            fs.rmSync(target);
            continue;
          }
        }
        hashes.add(sha256);
        const entry = {
          file,
          sha256,
          license: 'CC0',
          source: SOURCE,
          artwork_type: type,
          id: record.id,
          accession_number: record.accession_number ?? null,
          title: text(record.title),
          credit: text(record.creditline),
          record_url: text(record.url),
          image_url: url,
        };
        const before = fs.existsSync(manifest) ? fs.readFileSync(manifest, 'utf8') : '';
        const gap = before && !before.endsWith('\n') ? '\n' : '';
        fs.appendFileSync(manifest, `${gap}${JSON.stringify(entry)}\n`);
        for (const name of names) known.add(name);
        held += 1;
        added += 1;
      }
      if (records.length < PAGE) break;
    }
    result.added[type] = added;
    result.held[type] = held;
    if (held < perType) result.short.push(type);
  }
  return result;
}

const NOTES = (result: TopUpResult): string => `# Cleveland open-access originals

Added by scripts/dataset/run.mjs topup. Do not commit or publish the pictures or the manifest.

Only records the museum marks CC0 are taken. Each manifest line keeps the licence, credit line,
record address and SHA-256. Source: Cleveland Museum of Art, Open Access.

${Object.entries(result.held)
  .map(([type, count]) => `- ${type}: ${count}`)
  .join('\n')}
`;

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { ref: { type: 'string' } } });
  const ref = values.ref ?? path.join(os.homedir(), 'teka-ref');
  const result = await topUp({
    originals: path.join(ref, 'originals'),
    manifest: findManifest(ref),
  });
  fs.writeFileSync(path.join(ref, 'TOPUP-NOTES.md'), NOTES(result));
  for (const type of TOPUP_TYPES) {
    console.log(`${type}: ${result.added[type]} added, ${result.held[type]} from the museum in all.`);
  }
  if (result.short.length > 0) console.log(`Fewer than wanted: ${result.short.join(', ')}.`);
}
