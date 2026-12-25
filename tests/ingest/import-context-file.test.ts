import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allocateImportFolderName, buildImportFolderBase } from '../../src/core/import-session/names';
import { detectImportContext, readImportContextFile } from '../../src/core/ingest/import-context-file';
import {
  IMPORT_CONTEXT_FILE,
  emptyImportContext,
  type ImportContextFile,
} from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const NOW = '2026-11-30T10:00:00.000Z';

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = createTempDir('teka-import-context-');
});

afterEach(() => {
  cleanupTempDir(tmpRoot);
});

describe('import folder names', () => {
  it('names an event import after the venue and the event', () => {
    expect(
      buildImportFolderBase(
        {
          ...emptyImportContext(),
          captureType: 'exhibition',
          venue: 'Example Gallery',
          eventName: 'Ciche ogrody',
        },
        NOW,
      ),
    ).toBe('import_example-gallery_ciche-ogrody_2026-11-30');
  });

  it('names a studio shoot after the photographer, and never produces an empty segment', () => {
    expect(
      buildImportFolderBase({ ...emptyImportContext(), photographer: 'Maria Gilissen' }, NOW),
    ).toBe('import_maria-gilissen_untitled_2026-11-30');
    expect(buildImportFolderBase(emptyImportContext(), NOW)).toBe('import_shoot_untitled_2026-11-30');
  });

  it('settles uniqueness at creation, never later', () => {
    const taken: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      const name = allocateImportFolderName(tmpRoot, 'import_a');
      fs.mkdirSync(path.join(tmpRoot, name));
      taken.push(name);
    }
    expect(taken).toEqual(['import_a', 'import_a_02', 'import_a_03']);
  });
});

describe('reading import.json back', () => {
  function writeContext(folder: string, patch: Partial<ImportContextFile> = {}): void {
    fs.mkdirSync(path.join(folder, 'edited'), { recursive: true });
    fs.writeFileSync(
      path.join(folder, IMPORT_CONTEXT_FILE),
      JSON.stringify({ schema: 1, ...emptyImportContext(), venue: 'Example Gallery', ...patch }),
    );
  }

  it('finds the context whether the folder itself or its edited/ subfolder was selected', () => {
    const folder = path.join(tmpRoot, 'renamed by hand');
    writeContext(folder);
    expect(detectImportContext(folder)?.context.venue).toBe('Example Gallery');
    expect(detectImportContext(path.join(folder, 'edited'))?.folderPath).toBe(folder);
  });

  it('returns nothing for a folder without the file, or with a damaged or unknown one', () => {
    const plain = path.join(tmpRoot, 'plain');
    fs.mkdirSync(plain);
    expect(detectImportContext(plain)).toBeNull();
    fs.writeFileSync(path.join(plain, IMPORT_CONTEXT_FILE), '{ "schema": 1, "ven');
    expect(readImportContextFile(plain)).toBeNull();
    writeContext(plain, { schema: 9 as unknown as 1 });
    expect(readImportContextFile(plain)).toBeNull();
  });
});
