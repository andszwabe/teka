import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { WalTransactionEngine } from '../../src/core/transactions/tx-engine';
import { presentationPath, readPresentation } from '../../src/core/vault/presentation';
import { readVaultId } from '../../src/core/vault/vault-id';
import type { ImageStack } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
} from '../fixtures/helpers';

/**
 * Shot covers and shot order live in `<vault>/.teka/presentation.json` (docs/71): never in a photo,
 * never only in the index, and found again by the photo's identity rather than its name or place.
 */
describe('Covers and shot order in .teka/presentation.json', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let counter = 0;
  const opened: ArchiveService[] = [];

  beforeAll(() => {
    tmpRoot = createTempDir('teka-presentation-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const svc of opened.splice(0)) await svc.closeArchive();
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  /** Two shots, each a TIFF master with a web JPEG; the JPEG is the automatic cover. */
  async function makeVault() {
    counter += 1;
    const base = path.join(tmpRoot, String(counter));
    const vault = path.join(base, 'vault');
    const photos: string[] = [];
    for (const [i, work] of ['26_alpha', '26_beta'].entries()) {
      const dir = path.join(vault, '2026', work);
      fs.mkdirSync(dir, { recursive: true });
      const master = path.join(dir, `${work}_master.tif`);
      const web = path.join(dir, `${work}_web.jpg`);
      fs.writeFileSync(master, await make16BitTiffBuffer(200 + i * 40, 150));
      fs.writeFileSync(web, await makeJpegBuffer(120 + i * 20, 90, { r: 40 + i * 150, g: 90, b: 60 }));
      photos.push(master, web);
    }
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(base, 'cache'),
      configBaseDirOverride: path.join(base, 'config'),
    });
    const open = async (): Promise<ArchiveService> => {
      const svc = new ArchiveService(platform, engine);
      opened.push(svc);
      await svc.openArchive(vault);
      return svc;
    };
    const indexPath = (): string =>
      resolveArchiveCachePaths(platform.getCacheBaseDir(), vault, {
        dataBaseDir: platform.getDataBaseDir(),
        vaultId: readVaultId(vault),
      }).dbPath;
    const deleteIndex = (): void => {
      expect(fs.existsSync(indexPath())).toBe(true);
      for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${indexPath()}${suffix}`, { force: true });
    };
    return { vault, photos, open, indexPath, deleteIndex };
  }

  const shot = (svc: ArchiveService, name: string): ImageStack => {
    const found = svc.listStacks({}).find((stack) => stack.baseName === name);
    expect(found, name).toBeDefined();
    return found!;
  };
  const masterOf = (stack: ImageStack) => stack.files.find((f) => f.extension === '.tif')!;

  /** Beta before alpha, and alpha shown by its master: neither is the automatic result. */
  async function arrange(svc: ArchiveService): Promise<void> {
    const alpha = shot(svc, '26_alpha');
    expect(alpha.previewFile?.extension).toBe('.jpg');
    svc.setShotCover(alpha.shotKey, masterOf(alpha).fileId);
    await svc.reorderStacks([shot(svc, '26_beta').shotKey, alpha.shotKey]);
  }

  const state = (photos: string[]) =>
    photos.map((photo) => {
      const { mtimeMs, ino } = fs.statSync(photo);
      return { bytes: fs.readFileSync(photo).toString('base64'), mtimeMs, ino };
    });

  it('keeps covers and order when the index is deleted and rebuilt', async () => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    await arrange(svc);
    await svc.closeArchive();
    ctx.deleteIndex();

    const reopened = await ctx.open();
    expect(shot(reopened, '26_beta').stackOrder).toBe(1);
    expect(shot(reopened, '26_alpha').stackOrder).toBe(2);
    expect(shot(reopened, '26_alpha').previewFile?.extension).toBe('.tif');
    expect(shot(reopened, '26_beta').previewFile?.extension).toBe('.jpg');
  });

  it('writes readable JSON and leaves every photo untouched, without ExifTool or a transaction', async () => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    const before = state(ctx.photos);
    const { txEngine } = svc as unknown as { txEngine: WalTransactionEngine };
    const execute = vi.spyOn(txEngine, 'execute');
    const exifWrite = vi.spyOn(engine, 'writeMetadataToStaging');

    await arrange(svc);
    await svc.setStackOrder(shot(svc, '26_alpha').shotKey, 5);

    expect(execute).not.toHaveBeenCalled();
    expect(exifWrite).not.toHaveBeenCalled();
    expect(state(ctx.photos)).toEqual(before);

    const text = fs.readFileSync(presentationPath(ctx.vault), 'utf8');
    const saved = JSON.parse(text) as { schemaVersion: number; photos: unknown[] };
    expect(text).toBe(`${JSON.stringify(saved, null, 2)}\n`);
    expect(saved.schemaVersion).toBe(1);
    expect(saved.photos).toHaveLength(4);
    expect(saved.photos[0]).toEqual({
      documentId: null,
      contentHash: masterOf(shot(svc, '26_alpha')).imageDataHash,
      file: '2026/26_alpha/26_alpha_master.tif',
      order: 5,
      coverChosenAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
  });

  it.each([
    ['with the index in place', false],
    ['with the index deleted as well', true],
  ])('follows photos renamed and moved outside TEKA, %s', async (_, dropIndex) => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    await arrange(svc);
    await svc.closeArchive();

    const moved = path.join(ctx.vault, '2025', '25_gamma');
    fs.mkdirSync(moved, { recursive: true });
    fs.renameSync(ctx.photos[0], path.join(moved, '25_gamma_master.tif'));
    fs.renameSync(ctx.photos[1], path.join(moved, '25_gamma_web.jpg'));
    if (dropIndex) ctx.deleteIndex();

    const gamma = shot(await ctx.open(), '25_gamma');
    expect(gamma.previewFile?.fileNameNfc).toBe('25_gamma_master.tif');
    expect(gamma.stackOrder).toBe(2);
  });

  it('keeps the choice after a save gives the photo its DocumentID', async () => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    await arrange(svc);
    const alpha = shot(svc, '26_alpha');
    const metadata = masterOf(alpha).metadataJson;
    expect(metadata).not.toBeNull();
    await svc.saveStackMetadata(alpha.shotKey, { ...JSON.parse(metadata!), title: 'Fog' });

    const documentId = masterOf(shot(svc, '26_alpha')).xmpDocId;
    expect(documentId).toBeTruthy();
    expect(
      readPresentation(ctx.vault).find((photo) => photo.coverChosenAt !== undefined)?.documentId,
    ).toBe(documentId);
    await svc.closeArchive();
    ctx.deleteIndex();

    const reopened = shot(await ctx.open(), '26_alpha');
    expect(reopened.previewFile?.extension).toBe('.tif');
    expect(reopened.stackOrder).toBe(2);
  });

  /** Puts back what an index of schema 18 held: a `shot_covers` row for alpha's master. */
  function makeIndexOld(dbPath: string): void {
    const old = new Database(dbPath);
    old.exec(`CREATE TABLE shot_covers (
      shot_key TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(file_id) ON DELETE CASCADE,
      updated_at INTEGER NOT NULL
    )`);
    const { changes } = old
      .prepare(
        `INSERT INTO shot_covers SELECT shot_key, file_id, 1700000000000 FROM files
         WHERE file_name_nfc = '26_alpha_master.tif'`,
      )
      .run();
    expect(changes).toBe(1);
    old.prepare("UPDATE meta SET value = '18' WHERE key = 'schema_version'").run();
    old.close();
  }

  it('carries the covers of an old index over once, on the first open', async () => {
    const ctx = await makeVault();
    await (await ctx.open()).closeArchive();
    expect(fs.existsSync(presentationPath(ctx.vault))).toBe(false);
    makeIndexOld(ctx.indexPath());

    const svc = await ctx.open();
    expect(shot(svc, '26_alpha').previewFile?.extension).toBe('.tif');
    expect(readPresentation(ctx.vault)).toMatchObject([
      {
        file: '2026/26_alpha/26_alpha_master.tif',
        coverChosenAt: new Date(1700000000000).toISOString(),
      },
    ]);

    // The vault now has its own file, so another old index no longer has a say.
    svc.setShotCover(shot(svc, '26_alpha').shotKey, null);
    await svc.closeArchive();
    makeIndexOld(ctx.indexPath());
    expect(shot(await ctx.open(), '26_alpha').previewFile?.extension).toBe('.jpg');
  });

  it('merges uncovered legacy shot_covers into an existing presentation.json from another machine without touching existing covers or unrelated entries', async () => {
    const ctx = await makeVault();
    const initial = await ctx.open();
    const alphaMaster = masterOf(shot(initial, '26_alpha'));
    const betaWeb = shot(initial, '26_beta').files.find((f) => f.extension === '.jpg')!;
    await initial.closeArchive();

    const target = presentationPath(ctx.vault);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          photos: [
            {
              documentId: null,
              contentHash: betaWeb.imageDataHash,
              file: '2026/26_beta/26_beta_web.jpg',
              order: 1,
              coverChosenAt: '2026-12-20T10:00:00.000Z',
              machineNote: 'from-other-machine',
            },
            {
              documentId: null,
              contentHash: alphaMaster.imageDataHash,
              file: '2026/26_alpha/26_alpha_master.tif',
              order: 2,
            },
            {
              documentId: 'xmp.did:remote-only',
              contentHash: null,
              file: '2026/26_remote/26_remote_web.jpg',
              coverChosenAt: '2026-12-21T09:00:00.000Z',
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    // Schema 18 index has legacy covers for BOTH alpha master (uncovered) and beta master (covered by beta web).
    const old = new Database(ctx.indexPath());
    old.exec(`CREATE TABLE shot_covers (
      shot_key TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(file_id) ON DELETE CASCADE,
      updated_at INTEGER NOT NULL
    )`);
    old
      .prepare(
        `INSERT INTO shot_covers SELECT shot_key, file_id, 1700000000000 FROM files
         WHERE file_name_nfc = '26_alpha_master.tif'`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO shot_covers SELECT shot_key, file_id, 1700000001000 FROM files
         WHERE file_name_nfc = '26_beta_master.tif'`,
      )
      .run();
    old.prepare("UPDATE meta SET value = '18' WHERE key = 'schema_version'").run();
    old.close();

    const svc = await ctx.open();
    expect(shot(svc, '26_alpha').previewFile?.extension).toBe('.tif');
    expect(shot(svc, '26_alpha').stackOrder).toBe(2);
    expect(shot(svc, '26_beta').previewFile?.extension).toBe('.jpg');

    const saved = readPresentation(ctx.vault) as unknown as Array<Record<string, unknown>>;
    expect(saved.find((p) => p.file === '2026/26_beta/26_beta_web.jpg')).toEqual({
      documentId: null,
      contentHash: betaWeb.imageDataHash,
      file: '2026/26_beta/26_beta_web.jpg',
      order: 1,
      coverChosenAt: '2026-12-20T10:00:00.000Z',
      machineNote: 'from-other-machine',
    });
    expect(saved.find((p) => p.documentId === 'xmp.did:remote-only')).toEqual({
      documentId: 'xmp.did:remote-only',
      contentHash: null,
      file: '2026/26_remote/26_remote_web.jpg',
      coverChosenAt: '2026-12-21T09:00:00.000Z',
    });
    expect(saved.find((p) => p.file === '2026/26_alpha/26_alpha_master.tif')).toEqual({
      documentId: null,
      contentHash: alphaMaster.imageDataHash,
      file: '2026/26_alpha/26_alpha_master.tif',
      order: 2,
      coverChosenAt: new Date(1700000000000).toISOString(),
    });
    expect(saved.find((p) => p.file === '2026/26_beta/26_beta_master.tif')).toBeUndefined();

    // Done marker prevents re-applying on a later open.
    svc.setShotCover(shot(svc, '26_alpha').shotKey, null);
    await svc.closeArchive();
    makeIndexOld(ctx.indexPath());
    expect(shot(await ctx.open(), '26_alpha').previewFile?.extension).toBe('.jpg');
  });

  it('leaves a damaged presentation.json untouched and does not mark legacy carry-over done', async () => {
    const ctx = await makeVault();
    await (await ctx.open()).closeArchive();
    const target = presentationPath(ctx.vault);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '{broken');
    makeIndexOld(ctx.indexPath());

    const svc = await ctx.open();
    expect(fs.readFileSync(target, 'utf8')).toBe('{broken');
    expect(
      fs.readdirSync(path.dirname(target)).some((name) => name.includes('presentation.json.corrupt-')),
    ).toBe(true);
    expect(shot(svc, '26_alpha').previewFile?.extension).toBe('.jpg');
    await svc.closeArchive();

    fs.rmSync(target);
    makeIndexOld(ctx.indexPath());
    expect(shot(await ctx.open(), '26_alpha').previewFile?.extension).toBe('.tif');
  });

  it('reads a legacy StackOrder tag until TEKA saves an order, and never writes or removes it', async () => {
    const ctx = await makeVault();
    const beta = ctx.photos[3];
    const tagged = path.join(path.dirname(ctx.vault), 'tagged.jpg');
    await engine.writeMetadataToStaging(beta, tagged, ['-XMP-teka:StackOrder=1']);
    fs.copyFileSync(tagged, beta);

    const svc = await ctx.open();
    expect(shot(svc, '26_beta').stackOrder).toBe(1);
    expect(fs.existsSync(presentationPath(ctx.vault))).toBe(false);

    const before = state(ctx.photos);
    await svc.setStackOrder(shot(svc, '26_beta').shotKey, null);
    expect(shot(svc, '26_beta').stackOrder).toBeNull();
    expect(state(ctx.photos)).toEqual(before);
    await svc.closeArchive();
    ctx.deleteIndex();
    expect(shot(await ctx.open(), '26_beta').stackOrder).toBeNull();
  });

  it('replaces the file atomically: a failed write keeps the previous choices and no temp file', async () => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    await arrange(svc);
    const target = presentationPath(ctx.vault);
    const previous = fs.readFileSync(target, 'utf8');

    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated rename failure');
    });
    const alpha = shot(svc, '26_alpha');
    expect(() => svc.setShotCover(alpha.shotKey, null)).toThrow('simulated rename failure');

    expect(fs.readFileSync(target, 'utf8')).toBe(previous);
    expect(fs.readdirSync(path.dirname(target)).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(shot(svc, '26_alpha').previewFile?.extension).toBe('.tif');
  });

  it('refuses to change a file written by a newer version of TEKA', async () => {
    const ctx = await makeVault();
    const svc = await ctx.open();
    const target = presentationPath(ctx.vault);
    const newer = '{"schemaVersion":2,"photos":[]}';
    fs.writeFileSync(target, newer);
    const alpha = shot(svc, '26_alpha');
    expect(() => svc.setShotCover(alpha.shotKey, masterOf(alpha).fileId)).toThrow(/newer version/);
    expect(fs.readFileSync(target, 'utf8')).toBe(newer);
  });
});
