/**
 * Which works in a vault were picked out of a PDF, one record each in
 * `<vault>/.teka/pdf-pictures/<id>.json`: the PDF and page they came from. They are material about
 * another artist, so the vault owner's portfolio and website leave them out.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ArtworkSummary, ImageStack } from '../../shared/types';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from '../vault/root-guard';

export interface PickedPictureRecord {
  schemaVersion: 1;
  artistName: string;
  documentId: string;
  documentSha256: string;
  page: number;
  /** Hash of the picture's samples as read from the PDF: a repeat pick finds the work by it. */
  pixelSha256: string;
  artworkInvNo: string;
  width: number;
  height: number;
  addedAt: string;
}

const recordsDir = (vaultRoot: string): string =>
  path.join(path.resolve(vaultRoot), '.teka', 'pdf-pictures');

/** Every readable record, second copies made by a sync service included. */
export function readPickedPictures(vaultRoot: string): PickedPictureRecord[] {
  const dir = recordsDir(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const records: PickedPictureRecord[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    try {
      const record = readJson<Partial<PickedPictureRecord>>(path.join(dir, name));
      if (typeof record?.artworkInvNo === 'string' && typeof record.pixelSha256 === 'string') {
        records.push(record as PickedPictureRecord);
      }
    } catch (err) {
      console.warn('[TEKA] A picked picture record could not be read:', err);
    }
  }
  return records;
}

export function writePickedPicture(vaultRoot: string, record: PickedPictureRecord): void {
  const dir = recordsDir(vaultRoot);
  ensureDirInVault(vaultRoot, dir);
  writeJsonAtomic(path.join(dir, `${record.artworkInvNo.replace(/[^\w-]/g, '-')}.json`), record, {
    createDir: false,
  });
}

/** Takes picked pictures out of what Portfolio and the website are built from. */
export function withoutPickedPictures<T extends { artworks: ArtworkSummary[]; stacks: ImageStack[] }>(
  vaultRoot: string,
  input: T,
): T {
  const picked = new Set(readPickedPictures(vaultRoot).map((r) => r.artworkInvNo));
  if (picked.size === 0) return input;
  return {
    ...input,
    artworks: input.artworks.filter((a) => !picked.has(a.artworkInvNo)),
    stacks: input.stacks.filter((stack) => {
      const works = stack.metadata?.artworks ?? [];
      // A view that also shows one of the owner's works stays.
      return works.length === 0 || !works.every((w) => picked.has(w.invNo?.trim() ?? ''));
    }),
  };
}
