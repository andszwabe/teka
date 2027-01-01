import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LinkedArchive } from '../../shared/linked-archive';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from './root-guard';
import { isVaultId } from './vault-id';

/**
 * The artists' archives a vault links to: one small record each, in `<vault>/.teka/archives/<id>.json`.
 * Linking copies nothing and writes nothing into the linked vault. Keys this build does not know are
 * left alone, because a record is only ever created or deleted.
 */

const SCHEMA_VERSION = 1;
const ARCHIVE_ID = /^[0-9a-f-]{36}$/i;

function archivesDir(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'archives');
}

function parseEntry(raw: unknown, archiveId: string): LinkedArchive | null {
  const record = raw as { name?: unknown; vault?: { vaultId?: unknown; path?: unknown } } | null;
  const vaultId = record?.vault?.vaultId;
  const vaultPath = record?.vault?.path;
  if (typeof record?.name !== 'string' || !record.name.trim()) return null;
  if (typeof vaultId !== 'string' || !isVaultId(vaultId)) return null;
  if (typeof vaultPath !== 'string' || !path.isAbsolute(vaultPath)) return null;
  return { archiveId, name: record.name.trim(), vaultId, path: vaultPath };
}

/** Sorted by name. A damaged record is reported and left where it is. */
export function readLinkedArchives(vaultRoot: string): LinkedArchive[] {
  const dir = archivesDir(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const archives: LinkedArchive[] = [];
  for (const name of names) {
    const archiveId = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !ARCHIVE_ID.test(archiveId)) continue;
    try {
      const entry = parseEntry(readJson<unknown>(path.join(dir, name)), archiveId);
      if (entry) archives.push(entry);
    } catch (err) {
      console.warn('[TEKA] A linked artist archive could not be read:', err);
    }
  }
  return archives.sort((a, b) => a.name.localeCompare(b.name));
}

export function addLinkedArchive(
  vaultRoot: string,
  link: { name: string; vaultId: string; path: string },
): LinkedArchive {
  const archiveId = crypto.randomUUID();
  const dir = archivesDir(vaultRoot);
  ensureDirInVault(vaultRoot, dir);
  writeJsonAtomic(
    path.join(dir, `${archiveId}.json`),
    {
      schemaVersion: SCHEMA_VERSION,
      name: link.name,
      vault: { vaultId: link.vaultId, path: link.path },
      linkedAt: new Date().toISOString(),
    },
    { createDir: false },
  );
  return { archiveId, ...link };
}

/** Removes the record only; the artist's vault is not touched. */
export function removeLinkedArchive(vaultRoot: string, archiveId: string): void {
  if (!ARCHIVE_ID.test(archiveId)) return;
  fs.rmSync(path.join(archivesDir(vaultRoot), `${archiveId}.json`), { force: true });
}
