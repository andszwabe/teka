import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findConflictOriginal } from '../../src/core/identity/conflict-copy';
import { driveConflictMarker } from '../../src/core/naming/patterns';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { shouldIgnoreFsEntry } from '../../src/core/scanner/classify';
import { scanArchiveDirectory } from '../../src/core/scanner/scanner';
import type { FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const COPIES: Array<[client: string, copy: string, marker: string, original: string]> = [
  ['Google Drive', 'photo (1).jpg', '(1)', 'photo.jpg'],
  ['Dropbox', "photo (Alice's conflicted copy 2026-12-01).jpg", "(Alice's conflicted copy 2026-12-01)", 'photo.jpg'],
  ['Dropbox', 'photo (conflicted copy 2026-12-01 101500).jpg', '(conflicted copy 2026-12-01 101500)', 'photo.jpg'],
  ['Dropbox', "photo's conflicted copy 2026-12-01.jpg", "'s conflicted copy 2026-12-01", 'photo.jpg'],
  ['OneDrive', 'photo-DESKTOP-4F7K2QX.jpg', '-DESKTOP-4F7K2QX', 'photo.jpg'],
  ['OneDrive', 'photo-LAPTOP-9A8B7C6D-2.jpg', '-LAPTOP-9A8B7C6D-2', 'photo.jpg'],
  ['iCloud', 'fog_40x30cm_web 2.jpg', ' 2', 'fog_40x30cm_web.jpg'],
  ['iCloud', 'fog_40x30cm_master_01 3.tif', ' 3', 'fog_40x30cm_master_01.tif'],
  // The number is in the extension as well.
  ['iCloud', 'fog_40x30cm_crop 2.cr2', ' 2', 'fog_40x30cm_crop.cr2'],
];

describe('names of sync-conflict copies', () => {
  it.each(COPIES)('%s: %s', (_client, copy, marker, original) => {
    expect(driveConflictMarker(copy)).toBe(marker);
    const asked: string[] = [];
    findConflictOriginal(
      { assetRole: 'sync_conflict', canonicalNfcPath: `/vault/${copy}`, fileNameNfc: copy },
      (p) => {
        asked.push(p);
        return null;
      },
    );
    expect(asked).toEqual([`/vault/${original}`]);
  });

  it.each([
    'Untitled 2.jpg',
    'IMG_0001 2.jpg',
    'Studio 2026.jpg',
    'fog_40x30cm_web_02.jpg',
    'fog_40x30cm_web 1.jpg',
    'photo-STUDIO.jpg',
    'photo-MACBOOK-2.jpg',
    'The-LAPTOP-PAINTING.jpg',
    'photo-desktop-4f7k2qx.jpg',
    'My conflicted copy.jpg',
    'Conflicted (red).jpg',
  ])('an ordinary name stays ordinary: %s', (name) => {
    expect(driveConflictMarker(name)).toBeNull();
  });
});

describe('a scan of a synced folder', () => {
  let vault: string;
  const platform = createDefaultPlatformAdapter();
  const scan = (): Promise<FileRecord[]> => scanArchiveDirectory(vault, platform);

  beforeEach(() => {
    vault = createTempDir('teka-sync-files-');
  });
  afterEach(() => cleanupTempDir(vault));

  it('marks each conflict copy and keeps it apart from its original', async () => {
    const bytes = await makeJpegBuffer(40, 30);
    const names = ['fog_40x30cm_web.jpg', 'fog_40x30cm_web 2.jpg', 'fog_40x30cm_web-DESKTOP-4F7K2QX.jpg'];
    for (const name of names) fs.writeFileSync(path.join(vault, name), bytes);
    const files = await scan();
    const conflicts = files.filter((file) => file.assetRole === 'sync_conflict');
    expect(conflicts.map((file) => file.fileNameNfc).sort()).toEqual(names.slice(1).sort());
    expect(new Set(files.map((file) => file.fileId)).size).toBe(3);
    expect(new Set(files.map((file) => file.shotKey)).size).toBe(3);
  });

  it('leaves out temporary files, but an import still sees them', async () => {
    const temporary = [
      '~$notes.docx',
      '.~lock.notes.odt#',
      'photo.jpg.TMP',
      'photo.jpg.crdownload',
      'photo.jpg.part',
      'photo.jpg.partial',
    ];
    for (const name of temporary) {
      fs.writeFileSync(path.join(vault, name), 'x');
      expect(shouldIgnoreFsEntry(name)).toBe(false);
    }
    for (const folder of ['.tmp.driveupload', '.tmp.drivedownload', '.dropbox.cache', 'old.tmp']) {
      fs.mkdirSync(path.join(vault, folder));
      fs.writeFileSync(path.join(vault, folder, 'inside.txt'), 'x');
    }
    fs.writeFileSync(path.join(vault, 'template.txt'), 'x');
    // A folder somebody named `old.tmp` is the user's own.
    expect((await scan()).map((file) => file.relativeNfcPath).sort()).toEqual([
      'old.tmp/inside.txt',
      'template.txt',
    ]);
  });
});
