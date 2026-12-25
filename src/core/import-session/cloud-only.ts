import path from 'node:path';
import type { PlatformAdapter } from '../platform/types';
import { ImportRefusalError } from './types';

/**
 * A cloud-only file (`SF_DATALESS`) has a name and a size but no bytes on this computer. Any read —
 * a hash, a decode, a copy — would make Google Drive download it, or fail halfway. The import asks
 * the platform adapter first and refuses, so the artist decides what to download.
 */

const NAMED_FILES = 5;

export function cloudOnlyRefusal(fsPaths: readonly string[]): ImportRefusalError {
  const names = fsPaths.slice(0, NAMED_FILES).map((fsPath) => path.basename(fsPath)).join(', ');
  const more = fsPaths.length > NAMED_FILES ? ', …' : '';
  const one = fsPaths.length === 1;
  return new ImportRefusalError(
    'FILE_CLOUD_ONLY',
    `${fsPaths.length} file${one ? ' is' : 's are'} cloud-only and not on this computer: ${names}${more}. ` +
      `Folder: ${path.dirname(fsPaths[0])}.`,
    [`Download ${one ? 'it' : 'them'} in Google Drive (make available offline), then try again.`],
  );
}

/** A path that cannot be examined is not cloud-only: the read that follows reports why. */
export async function isCloudOnly(platform: PlatformAdapter, fsPath: string): Promise<boolean> {
  try {
    const stat = await platform.statEntry(fsPath);
    return stat.isFile && stat.isDataless;
  } catch {
    return false;
  }
}

/** Refuses when any of these files is cloud-only; none of them is read. */
export async function assertFilesLocal(
  platform: PlatformAdapter,
  fsPaths: readonly string[],
): Promise<void> {
  const cloudOnly: string[] = [];
  for (const fsPath of fsPaths) {
    if (await isCloudOnly(platform, fsPath)) cloudOnly.push(fsPath);
  }
  if (cloudOnly.length > 0) throw cloudOnlyRefusal(cloudOnly);
}
