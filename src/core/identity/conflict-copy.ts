import path from 'node:path';
import type { FileRecord } from '../../shared/types';
import { driveConflictMarker } from '../naming/patterns';

type WithRole = { assetRole?: FileRecord['assetRole'] };

/**
 * Sync-conflict copies (`photo (1).jpg`, set aside by a sync client) are shown like any file and never
 * trusted: a copy says something about a work or an event only when no other file does (docs/66_OBJECT-MODEL.md).
 */
export function isConflictCopy(file: WithRole): boolean {
  return file.assetRole === 'sync_conflict';
}

/** The files that may speak: all but the conflict copies, or the copies when nothing else is there. */
export function trustedFiles<T extends WithRole>(files: readonly T[]): readonly T[] {
  const originals = files.filter((file) => !isConflictCopy(file));
  return originals.length > 0 ? originals : files;
}

/** The file a conflict copy was set aside from, when it is still beside the copy; null otherwise. */
export function findConflictOriginal(
  file: Pick<FileRecord, 'assetRole' | 'canonicalNfcPath' | 'fileNameNfc'>,
  fileAtPath: (canonicalNfcPath: string) => FileRecord | null | undefined,
): FileRecord | null {
  if (!isConflictCopy(file)) return null;
  let name = file.fileNameNfc;
  // A copy of a copy (`photo (1) (2).jpg`) leads back to the same photo.
  let marker = driveConflictMarker(name);
  while (marker !== null) {
    const at = name.lastIndexOf(marker);
    if (at < 0) return null;
    name = name.slice(0, at).trimEnd() + name.slice(at + marker.length);
    marker = driveConflictMarker(name);
  }
  return fileAtPath(path.join(path.dirname(file.canonicalNfcPath), name)) ?? null;
}
