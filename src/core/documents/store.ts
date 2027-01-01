import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ArtistDocument, DocumentCondition } from '../../shared/documents';
import { hashFileStream } from '../identity';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import type { RawTagRecord } from '../metadata/exiftool-adapter';
import type { PlatformAdapter } from '../platform/types';
import { ensureDirInVault } from '../vault/root-guard';

/**
 * PDFs of the artists a vault links to. The file is copied unchanged into `<vault>/_documents/` and
 * described by one record in `<vault>/.teka/documents/<id>.json`. The record is written last, so an
 * interrupted import leaves at most a complete copy that the next attempt takes over. Records follow
 * the artist's vault id, so they are still there after the link is removed and made again.
 */

export const DOCUMENTS_FOLDER = '_documents';

const SCHEMA_VERSION = 1;
const DOCUMENT_ID = /^[0-9a-f-]{36}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_STEM = 100;

export type DocumentRecord = Omit<ArtistDocument, 'available'> & { artistVaultId: string };

export interface DocumentDeps {
  platform: Pick<PlatformAdapter, 'statEntry'>;
  readTags: (filePath: string) => Promise<RawTagRecord>;
}

function recordsDir(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'documents');
}

/** A plain `.pdf` name that cannot lead anywhere but into `_documents/`. */
function isStoredName(name: string): boolean {
  return name === path.basename(name) && !name.startsWith('.') && !name.includes('\\') && /\.pdf$/i.test(name);
}

function parseRecord(raw: unknown, documentId: string): DocumentRecord | null {
  const r = raw as Partial<Record<keyof DocumentRecord | 'path', unknown>> | null;
  const stored = typeof r?.path === 'string' ? r.path.split('/') : [];
  const fileName = stored[1];
  if (stored.length !== 2 || stored[0] !== DOCUMENTS_FOLDER || !isStoredName(fileName)) return null;
  if (typeof r?.artistVaultId !== 'string' || typeof r.sha256 !== 'string') return null;
  if (!SHA256.test(r.sha256) || typeof r.size !== 'number') return null;
  return {
    documentId,
    artistVaultId: r.artistVaultId,
    fileName,
    originalName: typeof r.originalName === 'string' ? r.originalName : fileName,
    title: typeof r.title === 'string' ? r.title : null,
    pageCount: typeof r.pageCount === 'number' ? r.pageCount : null,
    condition: r.condition === 'encrypted' || r.condition === 'damaged' ? r.condition : 'ok',
    sha256: r.sha256,
    size: r.size,
    addedAt: typeof r.addedAt === 'string' ? r.addedAt : '',
  };
}

/** Newest first. A record that cannot be read is reported and left where it is. */
export function readDocumentRecords(vaultRoot: string): DocumentRecord[] {
  const dir = recordsDir(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const records: DocumentRecord[] = [];
  for (const name of names) {
    const documentId = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !DOCUMENT_ID.test(documentId)) continue;
    try {
      const record = parseRecord(readJson<unknown>(path.join(dir, name)), documentId);
      if (record) records.push(record);
    } catch (err) {
      console.warn('[TEKA] A document record could not be read:', err);
    }
  }
  return records.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

/** `_documents/` itself must be an ordinary folder: a link there would lead out of the vault. */
function isOrdinaryFolder(folder: string): boolean {
  return fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * The record's file as a full path, or null when it is not there to be read. Only an ordinary file
 * directly inside `_documents/` is ever returned, and a cloud-only one is not opened.
 */
export async function locateDocument(
  vaultRoot: string,
  record: Pick<DocumentRecord, 'fileName'>,
  platform: DocumentDeps['platform'],
): Promise<string | null> {
  const folder = path.join(path.resolve(vaultRoot), DOCUMENTS_FOLDER);
  if (!isStoredName(record.fileName) || !isOrdinaryFolder(folder)) return null;
  const filePath = path.join(folder, record.fileName);
  if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return null;
  return (await platform.statEntry(filePath)).isDataless ? null : filePath;
}

function safeStem(originalName: string): string {
  const stem = originalName
    .normalize('NFC')
    .replace(/\.pdf$/i, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '-')
    .slice(0, MAX_STEM)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!stem) return 'document';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? `${stem}-file` : stem;
}

/** The name is made here, once: the original one, or with part of the hash when that is taken. */
async function chooseName(folder: string, originalName: string, sha256: string): Promise<string> {
  const stem = safeStem(originalName);
  for (const name of [`${stem}.pdf`, `${stem}_${sha256.slice(0, 8)}.pdf`, `${stem}_${sha256}.pdf`]) {
    const target = path.join(folder, name);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return name;
    // A copy left by an import that was interrupted before its record was written.
    if (stat.isFile() && (await hashFileStream(target)) === sha256) return name;
  }
  throw new Error('A different file already has this name in _documents. Nothing was changed.');
}

/** Copies through a temporary file, so the final name only ever holds a complete, checked copy. */
async function copyChecked(source: string, target: string, sha256: string): Promise<void> {
  if (fs.existsSync(target)) return;
  const temp = path.join(path.dirname(target), `.teka-tmp-${crypto.randomUUID()}`);
  try {
    await fs.promises.copyFile(source, temp, fs.constants.COPYFILE_EXCL);
    const handle = await fs.promises.open(temp, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if ((await hashFileStream(temp)) !== sha256) {
      throw new Error('The copy did not match the original, so it was thrown away. Try adding it again.');
    }
    await fs.promises.rename(temp, target);
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

function text(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' || typeof first === 'number' ? String(first).trim() || null : null;
}

function describe(tags: RawTagRecord): {
  title: string | null;
  pageCount: number | null;
  condition: DocumentCondition;
} {
  const pages = Number(tags['PDF:PageCount']);
  const pageCount = Number.isInteger(pages) && pages > 0 ? pages : null;
  const encrypted = tags['PDF:Encryption'] !== undefined;
  const broken = tags['File:FileType'] !== 'PDF' || tags['ExifTool:Error'] !== undefined;
  return {
    title: text(tags['XMP-dc:Title']) ?? text(tags['PDF:Title']),
    pageCount,
    condition: encrypted ? 'encrypted' : broken || pageCount === null ? 'damaged' : 'ok',
  };
}

/**
 * Adds one PDF for the artist whose vault id is given. The source is only read. The same content
 * added again for the same artist adds nothing; it does bring back a copy that has gone missing.
 */
export async function importDocument(
  deps: DocumentDeps,
  vaultRoot: string,
  artistVaultId: string,
  sourcePath: string,
): Promise<'added' | 'duplicate'> {
  const source = path.resolve(sourcePath);
  const originalName = path.basename(source);
  if (!/\.pdf$/i.test(originalName)) throw new Error('Only PDF files can be added here.');
  const facts = await deps.platform.statEntry(source);
  if (facts.isDataless) {
    throw new Error('This file is only in the cloud. Download it first, then add it again.');
  }
  const { size } = await fs.promises.stat(source);
  const sha256 = await hashFileStream(source);

  const records = readDocumentRecords(vaultRoot);
  const same = records.filter((r) => r.sha256 === sha256);
  const own = same.find((r) => r.artistVaultId === artistVaultId);

  const folder = path.join(path.resolve(vaultRoot), DOCUMENTS_FOLDER);
  ensureDirInVault(vaultRoot, folder);
  if (!isOrdinaryFolder(folder)) {
    throw new Error('“_documents” in your vault is not an ordinary folder, so nothing was added.');
  }

  if (own) {
    await copyChecked(source, path.join(folder, own.fileName), sha256);
    return 'duplicate';
  }
  // Another artist's entry may already hold the same file: one copy serves both.
  let fileName: string | null = null;
  for (const other of same) {
    const held = await locateDocument(vaultRoot, other, deps.platform);
    if (held && (await hashFileStream(held)) === sha256) {
      fileName = other.fileName;
      break;
    }
  }
  fileName ??= await chooseName(folder, originalName, sha256);
  const target = path.join(folder, fileName);
  await copyChecked(source, target, sha256);

  const documentId = crypto.randomUUID();
  const dir = recordsDir(vaultRoot);
  ensureDirInVault(vaultRoot, dir);
  writeJsonAtomic(
    path.join(dir, `${documentId}.json`),
    {
      schemaVersion: SCHEMA_VERSION,
      artistVaultId,
      path: `${DOCUMENTS_FOLDER}/${fileName}`,
      originalName,
      sha256,
      size,
      ...describe(await deps.readTags(target)),
      addedAt: new Date().toISOString(),
    },
    { createDir: false },
  );
  return 'added';
}
