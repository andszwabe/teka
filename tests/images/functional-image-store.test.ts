import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_COVER_HEIGHT,
  DEFAULT_COVER_WIDTH,
  FunctionalImageError,
  FunctionalImageStore,
  allocateFunctionalImageFileName,
  buildSafeFunctionalImageStem,
} from '../../src/core/images/functional-image-store';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { readOrCreateVaultId } from '../../src/core/vault/vault-id';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const dirs: string[] = [];

function makeTmp(prefix: string): string {
  const d = createTempDir(prefix);
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanupTempDir(dirs.pop()!);
  }
});

describe('FunctionalImageStore', () => {
  it('derives safe filenames via foldToLatin, keeps non-Latin fallback unique, and suffixes collisions', () => {
    expect(buildSafeFunctionalImageStem('Example Gallery', 'venue', 'example gallery')).toBe(
      'Example-Gallery',
    );
    expect(buildSafeFunctionalImageStem('Galeria Łódzka', 'venue', 'galeria lodzka')).toBe(
      'Galeria-Lodzka',
    );
    expect(buildSafeFunctionalImageStem('Café Müller', 'venue', 'cafe muller')).toBe(
      'Cafe-Muller',
    );

    const nonLatinA = buildSafeFunctionalImageStem('갤러리 가', 'venue', 'key-a');
    const nonLatinB = buildSafeFunctionalImageStem('갤러리 나', 'venue', 'key-b');
    expect(nonLatinA).toMatch(/^venue-[0-9a-f]{8}$/);
    expect(nonLatinB).toMatch(/^venue-[0-9a-f]{8}$/);
    expect(nonLatinA).not.toBe(nonLatinB);

    const existing = {
      'example gallery': {
        key: 'example gallery',
        label: 'Example Gallery',
        slot: 'cover',
        fileName: 'Example-Gallery_cover.jpg',
        origin: 'auto' as const,
        source: {},
        selectedAt: '2026-12-31T00:00:00.000Z',
        missing: false,
        revision: 1,
      },
    };
    // Existing entry keeps its stable filename.
    expect(
      allocateFunctionalImageFileName(existing, 'example gallery', 'Example Gallery Renamed', 'cover', 'venue'),
    ).toBe('Example-Gallery_cover.jpg');
    // Colliding distinct key gets a deterministic short suffix (case-insensitive check).
    const clash = allocateFunctionalImageFileName(
      existing,
      'example-gallery-alt',
      'example gallery',
      'cover',
      'venue',
    );
    expect(clash).toMatch(/^example-gallery-[0-9a-f]{6}_cover\.jpg$/);
    expect(clash.toLowerCase()).not.toBe('example-gallery_cover.jpg');
  });

  it('processes images to 900x600 JPEG with alpha flattened and all metadata stripped', async () => {
    const tmp = makeTmp('teka-fnimg-');
    const srcPng = path.join(tmp, 'source.png');
    const pngWithAlphaAndMeta = await sharp({
      create: { width: 1200, height: 1200, channels: 4, background: { r: 20, g: 120, b: 180, alpha: 0.5 } },
    })
      .withMetadata({ exif: { IFD0: { Artist: 'Marcel Broodthaers', Copyright: 'Test' } } })
      .png()
      .toBuffer();
    fs.writeFileSync(srcPng, pngWithAlphaAndMeta);

    const store = new FunctionalImageStore(path.join(tmp, 'images'), 'venues');
    const outPath = await store.processAndWriteJpeg(srcPng, 'Example-Gallery_cover.jpg');
    const meta = await sharp(outPath).metadata();

    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(DEFAULT_COVER_WIDTH);
    expect(meta.height).toBe(DEFAULT_COVER_HEIGHT);
    expect(meta.hasAlpha).toBeFalsy();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.icc).toBeUndefined();
  });

  it('rejects corrupt/missing files with plain errors without touching existing valid cover', async () => {
    const tmp = makeTmp('teka-fnimg-err-');
    const validSrc = path.join(tmp, 'valid.png');
    const corruptSrc = path.join(tmp, 'corrupt.jpg');
    fs.writeFileSync(
      validSrc,
      await sharp({
        create: { width: 600, height: 400, channels: 3, background: { r: 80, g: 80, b: 80 } },
      })
        .png()
        .toBuffer(),
    );
    fs.writeFileSync(corruptSrc, Buffer.from('not an image at all'));

    const store = new FunctionalImageStore(path.join(tmp, 'images'), 'venues');
    const outPath = await store.processAndWriteJpeg(validSrc, 'Example-Gallery_cover.jpg');
    const before = fs.readFileSync(outPath);

    await expect(
      store.processAndWriteJpeg(corruptSrc, 'Example-Gallery_cover.jpg'),
    ).rejects.toBeInstanceOf(FunctionalImageError);
    await expect(
      store.processAndWriteJpeg(path.join(tmp, 'missing.jpg'), 'Example-Gallery_cover.jpg'),
    ).rejects.toThrow(/Could not find/i);

    expect(fs.readFileSync(outPath).equals(before)).toBe(true);
  });

  it('rejects path traversal and stores images in app data outside the vault', () => {
    const tmp = makeTmp('teka-fnimg-path-');
    const vaultRoot = path.join(tmp, 'vault');
    fs.mkdirSync(vaultRoot, { recursive: true });
    const vaultId = readOrCreateVaultId(vaultRoot);
    const adapter = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmp, 'cache'),
      configBaseDirOverride: path.join(tmp, 'data'),
    });
    const paths = resolveArchiveCachePaths(adapter.getCacheBaseDir(), vaultRoot, {
      dataBaseDir: adapter.getDataBaseDir(),
      vaultId,
    });

    expect(paths.imagesDir).toBe(path.join(adapter.getDataBaseDir(), 'archives', vaultId, 'images'));
    expect(paths.imagesDir.startsWith(vaultRoot)).toBe(false);
    expect(paths.imagesDir.startsWith(adapter.getCacheBaseDir())).toBe(false);

    const store = new FunctionalImageStore(paths.imagesDir, 'venues');
    expect(store.resolveSafeFilePath('../escape.jpg')).toBeNull();
    expect(store.resolveSafeFilePath('sub/file.jpg')).toBeNull();
    expect(store.resolveSafeFilePath('sub\\file.jpg')).toBeNull();
    expect(store.resolveSafeFilePath('..')).toBeNull();
    expect(store.resolveSafeFilePath('Example-Gallery_cover.jpg')).toBe(
      path.join(paths.imagesDir, 'venues', 'Example-Gallery_cover.jpg'),
    );
  });

  it('renames entries safely including case-only renames', async () => {
    const tmp = makeTmp('teka-fnimg-ren-');
    const src = path.join(tmp, 'src.png');
    fs.writeFileSync(
      src,
      await sharp({
        create: { width: 400, height: 300, channels: 3, background: { r: 100, g: 50, b: 50 } },
      })
        .png()
        .toBuffer(),
    );

    const store = new FunctionalImageStore(path.join(tmp, 'images'), 'venues');
    await store.processAndWriteJpeg(src, 'Old-Name_cover.jpg');
    store.upsertEntry({
      key: 'old name',
      label: 'Old Name',
      slot: 'cover',
      fileName: 'Old-Name_cover.jpg',
      origin: 'disk',
      source: { diskPath: 'src.png' },
      selectedAt: '2026-12-31T00:00:00.000Z',
      missing: false,
      revision: 1,
    });

    const renamed = await store.renameEntry('old name', 'galeria lodzka', 'Galeria Łódzka', 'venue');
    expect(renamed?.fileName).toBe('Galeria-Lodzka_cover.jpg');
    expect(renamed?.origin).toBe('disk');
    expect(store.hasFileOnDisk('Galeria-Lodzka_cover.jpg')).toBe(true);
    expect(store.hasFileOnDisk('Old-Name_cover.jpg')).toBe(false);
    expect(store.getEntry('old name')).toBeNull();
    expect(store.getEntry('galeria lodzka')?.label).toBe('Galeria Łódzka');
  });
});
