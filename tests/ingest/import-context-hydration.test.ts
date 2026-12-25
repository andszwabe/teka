import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { IMPORT_CONTEXT_FILE, emptyImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * Phase 2 of the pre-process (docs/69, D-96): selecting an import folder reads its `import.json` and scans `edited/`.
 * Nothing here may read a camera original as if it were a delivery.
 */
describe('Selecting an import folder prepares the describe stage', () => {
  let tmpRoot: string;
  let service: ArchiveService;
  let engine: PersistentExifToolEngine;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-import-hydration-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });
    service = new ArchiveService(platform, engine);
  });

  afterAll(async () => {
    await service.close();
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function makeImportFolder(name: string, withEdited: boolean): string {
    const folder = path.join(tmpRoot, 'vault', 'imports', name);
    fs.mkdirSync(path.join(folder, 'raw'), { recursive: true });
    fs.mkdirSync(path.join(folder, 'edited'), { recursive: true });
    fs.writeFileSync(
      path.join(folder, IMPORT_CONTEXT_FILE),
      JSON.stringify(
        {
          ...emptyImportContext(),
          schema: 1,
          captureType: 'exhibition',
          venue: 'Galeria Repassage',
          eventName: 'Ciche ogrody',
          photographer: 'Marta Nowak',
          year: '2026',
          created: '2026-11-30T10:00:00.000Z',
          updated: '2026-11-30T10:00:00.000Z',
          sourceLabel: 'CARD',
          fileCount: 1,
          totalBytes: 1,
        },
        null,
        2,
      ),
    );
    // A camera original in raw/ and one exported file in edited/.
    fs.writeFileSync(
      path.join(folder, 'raw', 'DSC01234.ARW'),
      'not-a-real-raw-but-never-read',
    );
    if (withEdited) {
      fs.writeFileSync(path.join(folder, 'edited', 'ciche-ogrody_01.jpg'), 'jpeg-bytes');
    }
    return folder;
  }

  it('reads the context and scans edited/, never the camera originals', async () => {
    const folder = makeImportFolder('import_galeria-repassage_ciche-ogrody_2026-11-30', true);
    const summary = await service.prepareIncomingSource(folder);

    expect(summary.importContext?.venue).toBe('Galeria Repassage');
    expect(summary.importContext?.eventName).toBe('Ciche ogrody');
    expect(summary.importAwaitingEdit).toBe(false);
    expect(summary.resolvedRootPath).toBe(path.join(folder, 'edited'));
    // Exactly the exported file, not the raw sitting beside it.
    expect(summary.fileCount).toBe(1);
    expect(
      summary.cards.flatMap((c) => c.files).map((f) => path.basename(f.rawFsPath)),
    ).toEqual(['ciche-ogrody_01.jpg']);
  });

  it('reports an import whose edit is not finished instead of scanning an empty folder', async () => {
    const folder = makeImportFolder('import_galeria-repassage_ciche-ogrody_2026-12-01', false);
    const summary = await service.prepareIncomingSource(folder);

    expect(summary.importAwaitingEdit).toBe(true);
    expect(summary.cards).toHaveLength(0);
    expect(summary.fileCount).toBe(0);
    // The context is still available, so the form is filled the moment the artist returns.
    expect(summary.importContext?.venue).toBe('Galeria Repassage');
  });

  it('leaves a plain folder exactly as before: no context, no redirection', async () => {
    const plain = path.join(tmpRoot, 'plain-delivery');
    fs.mkdirSync(plain, { recursive: true });
    fs.writeFileSync(path.join(plain, 'shot.jpg'), await makeJpegBuffer(80, 60));

    const summary = await service.prepareIncomingSource(plain);
    expect(summary.importContext ?? null).toBeNull();
    expect(summary.importAwaitingEdit).toBe(false);
    expect(summary.resolvedRootPath).toBe(plain);
    expect(summary.cards).toHaveLength(1);
  });
});
