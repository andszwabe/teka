/**
 * Which pictures in a vault were picked out of a PDF, one record per work number in
 * `<vault>/.teka/pdf-pictures/<id>.json`: the PDF and page they came from. They are material about
 * another artist, so the vault owner's portfolio and website leave them out, whatever their details
 * are later changed to.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ArtworkSummary, ImageStack } from '../../shared/types';
import { trustedFiles } from '../identity/conflict-copy';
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
  /** Every picture saved under this work number, when a work has more than one. */
  pixelSha256s?: string[];
  artworkInvNo: string;
  width: number;
  height: number;
  addedAt: string;
  /** Content keys of the saved files, as the index holds them. Absent in older records. */
  imageDataHashes?: string[];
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

const hashesOf = (record: PickedPictureRecord): string[] =>
  Array.isArray(record.imageDataHashes) ? record.imageDataHashes : [];

export const pixelHashesOf = (record: PickedPictureRecord): string[] => [
  record.pixelSha256,
  ...(Array.isArray(record.pixelSha256s) ? record.pixelSha256s : []),
];

/** Writes a record, keeping the content keys already recorded under the same work number. */
export function writePickedPicture(vaultRoot: string, record: PickedPictureRecord): void {
  const dir = recordsDir(vaultRoot);
  ensureDirInVault(vaultRoot, dir);
  // A number can be given out again once no file carries it; the earlier picture stays picked.
  const earlier = readPickedPictures(vaultRoot).filter(
    (r) => r.artworkInvNo === record.artworkInvNo,
  );
  const pixels = [...new Set([...earlier, record].flatMap(pixelHashesOf))];
  writeJsonAtomic(
    path.join(dir, `${record.artworkInvNo.replace(/[^\w-]/g, '-')}.json`),
    {
      ...record,
      ...(pixels.length > 1 ? { pixelSha256s: pixels } : {}),
      imageDataHashes: [...new Set([...earlier, record].flatMap(hashesOf))],
    },
    { createDir: false },
  );
}

/** Takes picked pictures out of what Portfolio and the website are built from. */
export function withoutPickedPictures<T extends { artworks: ArtworkSummary[]; stacks: ImageStack[] }>(
  vaultRoot: string,
  input: T,
): T {
  const records = readPickedPictures(vaultRoot);
  if (records.length === 0) return input;
  const picked = new Set(records.map((r) => r.artworkInvNo));
  const pickedContent = new Set(records.flatMap(hashesOf));
  const isPickedPicture = (stack: ImageStack): boolean =>
    trustedFiles(stack.files).some(
      (f) => f.imageDataHash !== null && pickedContent.has(f.imageDataHash),
    );
  const worksOf = (stack: ImageStack): string[] =>
    (stack.metadata?.artworks ?? []).map((w) => w.invNo?.trim() ?? '');

  const stacks: ImageStack[] = [];
  /** Works a picked picture was moved to, and works that still have another picture. */
  const movedTo = new Set<string>();
  const stillShown = new Set<string>();
  for (const stack of input.stacks) {
    const works = worksOf(stack);
    if (isPickedPicture(stack)) {
      for (const invNo of works) movedTo.add(invNo);
    } else if (works.length === 0 || !works.every((invNo) => picked.has(invNo))) {
      // A view that also shows one of the owner's works stays.
      stacks.push(stack);
      for (const invNo of works) stillShown.add(invNo);
    }
  }
  return {
    ...input,
    artworks: input.artworks.filter(
      ({ artworkInvNo: invNo }) =>
        !picked.has(invNo) && (!movedTo.has(invNo) || stillShown.has(invNo)),
    ),
    stacks,
  };
}
