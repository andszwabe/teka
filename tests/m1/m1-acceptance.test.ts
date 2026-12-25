import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FsEntryStat, PlatformAdapter } from '../../src/core/platform/types';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
  makeMinimalDocxBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

describe('Milestone 1 Acceptance Criteria', () => {
  let rootTmp: string;
  let archiveDir: string;
  let cacheBaseDir: string;
  let dataBaseDir: string;
  let service: ArchiveService;

  beforeAll(async () => {
    rootTmp = createTempDir('teka-m1-');
    archiveDir = path.join(rootTmp, 'archive');
    cacheBaseDir = path.join(rootTmp, 'os-cache');
    dataBaseDir = path.join(rootTmp, 'os-data');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(cacheBaseDir, { recursive: true });
    fs.mkdirSync(dataBaseDir, { recursive: true });

    const jpgBuf = await makeJpegBuffer(320, 240, { r: 200, g: 50, b: 40 });
    const tifBuf = await make16BitTiffBuffer(320, 240, { r: 30, g: 130, b: 95 });
    const cr3Buf = await makeSyntheticCr3Buffer(320, 240);

    // 1. Artwork folder with TIFF + JPEG + a camera original and its sidecar that the artist dropped in by hand,
    // a master-only TIFF, and a conflict copy. TEKA itself never puts a camera original in the archive (D-94), but a
    // vault may contain one, and scanning must still fold it into the shot by its base stem.
    const workDir = path.join(archiveDir, '2026', '26_swiatlo-nad-woda_100x120cm');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.tif'), tifBuf);
    fs.writeFileSync(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.jpg'), jpgBuf);
    fs.writeFileSync(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.cr3'), cr3Buf);
    fs.writeFileSync(
      path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop.xmp'),
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>',
    );
    // Master-only stack (no JPEG -> tests TIFF streaming thumbnail fallback)
    fs.writeFileSync(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_detail_01.tif'), tifBuf);
    // Google Drive sync conflict copy -> must NOT merge silently into the main stack
    fs.writeFileSync(path.join(workDir, '26_swiatlo-nad-woda_100x120cm_crop (1).jpg'), jpgBuf);

    // 2. Exhibition folder with install view + texts (.docx and .txt)
    const exhibDir = path.join(archiveDir, '2026', '26_repassage_ciche-ogrody');
    const textsDir = path.join(exhibDir, 'texts');
    fs.mkdirSync(textsDir, { recursive: true });
    fs.writeFileSync(path.join(exhibDir, '26_ciche-ogrody_install_01.jpg'), jpgBuf);
    fs.writeFileSync(path.join(textsDir, 'tekst-kuratorski.docx'), makeMinimalDocxBuffer());
    fs.writeFileSync(
      path.join(textsDir, 'nota-prasowa.txt'),
      'Ciche ogrody — wystawa indywidualna, Galeria Repassage, Warszawa.\n',
      'utf8',
    );

    // 3. Unclassified media, Polish diacritics (NFC and NFD), and RAW-only shot
    const miscDir = path.join(archiveDir, '2026', 'unsorted');
    fs.mkdirSync(miscDir, { recursive: true });
    fs.writeFileSync(path.join(miscDir, 'IMG_4821.jpg'), jpgBuf);
    const nfcName = 'Światło_nad_wodą_żółć.jpg'.normalize('NFC');
    const nfdName = 'Łódź_szkic_ćma.jpg'.normalize('NFD');
    fs.writeFileSync(path.join(miscDir, nfcName), jpgBuf);
    fs.writeFileSync(path.join(miscDir, nfdName), jpgBuf);
    fs.writeFileSync(path.join(miscDir, 'studio_raw_only.cr3'), cr3Buf);

    const basePlatform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheBaseDir, configBaseDirOverride: dataBaseDir });
    service = new ArchiveService(basePlatform);
  });

  afterAll(async () => {
    await service.close();
    cleanupTempDir(rootTmp);
  });

  it('stores SQLite WAL cache strictly outside the archive root', async () => {
    const opened = await service.openArchive(archiveDir);
    expect(opened.archiveRootNfc).toBe(archiveDir.normalize('NFC'));

    // No SQLite or WAL files inside the archive — ever. The vault's own control area (.teka/) holds the
    // vault identity (D-113), not a database: vault.json is the only machine file allowed in there.
    const archiveEntries = walkAllEntries(archiveDir);
    const forbidden = archiveEntries.filter(
      (p) => p.endsWith('.sqlite') || p.endsWith('-wal') || p.endsWith('-shm'),
    );
    expect(forbidden).toEqual([]);
    const tekaEntries = archiveEntries.filter((p) => p.includes('.teka'));
    expect(tekaEntries.map((p) => p.replace(`${archiveDir}/`, '')).sort()).toEqual([
      '.teka',
      '.teka/vault.json',
    ]);

    // The DB lives in app data keyed by the vault's own id (D-113), and uses WAL + synchronous = FULL
    const dbInfo = service.getDatabaseDiagnostics();
    expect(dbInfo.dbPath.startsWith(dataBaseDir)).toBe(true);
    expect(dbInfo.dbPath).toContain('archives');
    expect(dbInfo.journalMode).toBe('wal');
    expect(dbInfo.synchronous).toBe(2);
    expect(dbInfo.tables).toEqual(
      expect.arrayContaining([
        'files',
        'artworks',
        'artwork_references',
        'file_artworks',
        'events',
        'artwork_events',
        'file_events',
      ]),
    );
    // Crash-recovery state lives in its own file beside the disposable index.
    expect(dbInfo.tables).not.toContain('batch_tx');
    expect(dbInfo.tables).not.toContain('tx_ops');
    expect(dbInfo.tables).not.toContain('virtual_projects');
    expect(dbInfo.tables).not.toContain('exhibitions');
  });

  it('stacks TIFF + JPEG + CR3 + XMP into a single clean work_stack card', () => {
    const stacks = service.listStacks({});
    const cropStack = stacks.find((s) => s.baseName === '26_swiatlo-nad-woda_100x120cm_crop');
    expect(cropStack).toBeDefined();
    expect(cropStack!.assetRole).toBe('work_stack');
    expect(cropStack!.files.length).toBe(4);
    expect(cropStack!.files.map((f) => f.imageRole).sort()).toEqual([
      'master',
      'raw',
      'sidecar',
      'web',
    ]);
    // Primary preview prefers JPEG
    expect(cropStack!.previewFile?.imageRole).toBe('web');
  });

  it('visibly classifies unclassified media, accompanying texts, exhibition views, and Drive conflicts', () => {
    const stacks = service.listStacks({});

    const unclassified = stacks.find((s) => s.baseName === 'IMG_4821');
    expect(unclassified?.assetRole).toBe('unclassified_media');

    const docx = stacks.find((s) => s.baseName === 'tekst-kuratorski');
    expect(docx?.assetRole).toBe('accompanying_text');

    const txt = stacks.find((s) => s.baseName === 'nota-prasowa');
    expect(txt?.assetRole).toBe('accompanying_text');

    const install = stacks.find((s) => s.baseName === '26_ciche-ogrody_install_01');
    expect(install?.assetRole).toBe('exhibition_view');

    const conflict = stacks.find((s) => s.baseName === '26_swiatlo-nad-woda_100x120cm_crop (1)');
    expect(conflict).toBeDefined();
    expect(conflict!.assetRole).toBe('sync_conflict');
  });

  it('handles Polish diacritics in both NFC and NFD filenames cleanly', () => {
    const stacks = service.listStacks({});
    const nfcCard = stacks.find((s) => s.baseName === 'Światło_nad_wodą_żółć'.normalize('NFC'));
    const nfdCard = stacks.find((s) => s.baseName === 'Łódź_szkic_ćma'.normalize('NFC'));

    expect(nfcCard).toBeDefined();
    expect(nfdCard).toBeDefined();
    // canonical_nfc_path is always NFC
    expect(nfdCard!.files[0].canonicalNfcPath).toBe(
      nfdCard!.files[0].canonicalNfcPath.normalize('NFC'),
    );
    // raw_fs_path actually resolves on disk
    expect(fs.existsSync(nfdCard!.files[0].rawFsPath)).toBe(true);
  });

  it('generates cached thumbnails via JPEG -> TIFF -> RAW embedded preview cascade', async () => {
    const stacks = service.listStacks({});

    // 1. JPEG shrink-on-load
    const cropStack = stacks.find((s) => s.baseName === '26_swiatlo-nad-woda_100x120cm_crop')!;
    const webThumb = await service.getThumbnail(cropStack.previewFile!.fileId, 'grid');
    expect(webThumb.status).toBe('ready');
    if (webThumb.status === 'ready') {
      const meta = await sharp(webThumb.path).metadata();
      expect(meta.format).toBe('jpeg');
      expect(webThumb.path.startsWith(cacheBaseDir)).toBe(true);
    }

    // 2. Master-only TIFF fallback
    const tifStack = stacks.find((s) => s.baseName === '26_swiatlo-nad-woda_100x120cm_detail_01')!;
    const tifThumb = await service.getThumbnail(tifStack.previewFile!.fileId, 'grid');
    expect(tifThumb.status).toBe('ready');
    if (tifThumb.status === 'ready') {
      const meta = await sharp(tifThumb.path).metadata();
      expect(meta.format).toBe('jpeg');
    }

    // 3. RAW-only embedded JPEG preview extraction (ExifTool -b -PreviewImage)
    const rawStack = stacks.find((s) => s.baseName === 'studio_raw_only')!;
    expect(rawStack.previewFile?.imageRole).toBe('raw');
    const rawThumb = await service.getThumbnail(rawStack.previewFile!.fileId, 'grid');
    expect(rawThumb.status).toBe('ready');
    if (rawThumb.status === 'ready') {
      const meta = await sharp(rawThumb.path).metadata();
      expect(meta.format).toBe('jpeg');
    }
  });

  it('never reads SF_DATALESS cloud-only files during scan or thumbnail generation', async () => {
    const datalessTarget = path.join(archiveDir, '2026', 'unsorted', 'IMG_4821.jpg');
    const basePlatform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheBaseDir });
    const datalessPlatform: PlatformAdapter = {
      platformName: basePlatform.platformName,
      getCacheBaseDir: () => basePlatform.getCacheBaseDir(),
      getDataBaseDir: () => basePlatform.getCacheBaseDir(),
      getConfigBaseDir: () => basePlatform.getConfigBaseDir(),
      disableDatalessMaterializationForThread: () =>
        basePlatform.disableDatalessMaterializationForThread(),
      coordinatedReplace: (s, t) => basePlatform.coordinatedReplace(s, t),
      coordinatedMove: (s, d) => basePlatform.coordinatedMove(s, d),
      async statEntry(rawFsPath: string): Promise<FsEntryStat> {
        const st = await basePlatform.statEntry(rawFsPath);
        if (path.resolve(rawFsPath) === path.resolve(datalessTarget)) {
          return { ...st, isDataless: true };
        }
        return st;
      },
    };

    const datalessService = new ArchiveService(datalessPlatform);
    try {
      await datalessService.openArchive(archiveDir);
      const stacks = datalessService.listStacks({});
      const cloudStack = stacks.find((s) => s.baseName === 'IMG_4821')!;
      expect(cloudStack.hasCloudOnlyFiles).toBe(true);
      expect(cloudStack.previewFile?.isDataless).toBe(true);

      const thumb = await datalessService.getThumbnail(cloudStack.previewFile!.fileId, 'grid');
      expect(thumb.status).toBe('cloud_only');
    } finally {
      await datalessService.close();
    }
  });

  it('rebuilds the SQLite cache cleanly from scratch after cache deletion', async () => {
    const beforeStacks = service
      .listStacks({})
      .map((s) => ({
        shotKey: s.shotKey,
        assetRole: s.assetRole,
        fileCount: s.files.length,
      }))
      .sort((a, b) => a.shotKey.localeCompare(b.shotKey));

    await service.close();
    // Delete the entire OS cache directory
    fs.rmSync(cacheBaseDir, { recursive: true, force: true });
    expect(fs.existsSync(cacheBaseDir)).toBe(false);

    // Reopen with a brand-new ArchiveService instance
    const basePlatform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheBaseDir });
    service = new ArchiveService(basePlatform);
    await service.openArchive(archiveDir);

    const afterStacks = service
      .listStacks({})
      .map((s) => ({
        shotKey: s.shotKey,
        assetRole: s.assetRole,
        fileCount: s.files.length,
      }))
      .sort((a, b) => a.shotKey.localeCompare(b.shotKey));

    expect(afterStacks).toEqual(beforeStacks);
  });

  it('commits offline SIL OFL / Apache serif + sans fonts inside src/renderer/assets/fonts', () => {
    const fontsDir = path.resolve(__dirname, '..', '..', 'src', 'renderer', 'assets', 'fonts');
    expect(fs.existsSync(fontsDir)).toBe(true);
    const fontFiles = fs.readdirSync(fontsDir);
    expect(fontFiles.some((f) => /newsreader.*\.woff2$/i.test(f))).toBe(true);
    expect(fontFiles.some((f) => /inter.*\.woff2$/i.test(f))).toBe(true);
  });
});

function walkAllEntries(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    out.push(full);
    if (entry.isDirectory()) out.push(...walkAllEntries(full));
  }
  return out;
}
