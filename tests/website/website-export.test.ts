import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { websiteKitPath } from '../../src/core/website/write';
import { WebsiteService } from '../../src/electron/website/service';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

let tmp: string;
let vault: string;
let source: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-website-'));
  vault = path.join(tmp, 'vault');
  fs.mkdirSync(vault);
  source = path.join(vault, 'photo_web.jpg');
  await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 90, g: 90, b: 90 } },
  })
    .withExif({
      IFD0: { Artist: 'CANARY_EXIF' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 45/1 33/1' },
    })
    .jpeg()
    .toFile(source);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function artwork(n: number, title = `Example work ${n}`): ArtworkSummary {
  return {
    artworkInvNo: `INV-${String(n).padStart(4, '0')}`,
    title,
    creator: 'Marcel Broodthaers',
    year: '1968',
    dimensionsRaw: '40 x 30 cm',
    heightCm: null,
    widthCm: null,
    depthCm: null,
    medium: 'Oil on canvas',
    copyright: null,
    stackCount: 1,
    folderPathNfc: null,
  };
}

function stack(n: number, flagged: boolean, file: Partial<FileRecord> = {}): ImageStack {
  const record = {
    fileId: `f${n}`,
    shotKey: `shot-${n}`,
    rawFsPath: source,
    canonicalNfcPath: source,
    relativeNfcPath: 'photo_web.jpg',
    parentDirNfc: vault,
    logicalParentDirNfc: vault,
    fileNameNfc: 'photo_web.jpg',
    extension: '.jpg',
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 64,
    pixelHeight: 48,
    stSize: 100,
    stMtimeMs: 1,
    isDataless: false,
    imageDataHash: `hash-${n}`,
    headTailHash: null,
    xmpDocId: null,
    stackOrder: null,
    metadataJson: null,
    ...file,
  } as FileRecord;
  return {
    shotKey: record.shotKey,
    baseName: 'photo',
    logicalParentDirNfc: vault,
    assetRole: 'work_stack',
    files: [record],
    parsed: {},
    metadata: {
      destinations: flagged ? ['website'] : ['portfolio'],
      artworks: [{ invNo: artwork(n).artworkInvNo }],
      shotNote: 'CANARY_NOTE',
      shotDescription: 'Public photo text',
      captionExtra: 'Front view',
    } as unknown as DualLayerMetadata,
  } as unknown as ImageStack;
}

function serviceFor(
  artworks: ArtworkSummary[],
  stacks: ImageStack[],
  cache = 'cache',
): WebsiteService {
  const platform = createDefaultPlatformAdapter({
    cacheBaseDirOverride: path.join(tmp, cache),
    configBaseDirOverride: path.join(tmp, 'config'),
  });
  return new WebsiteService({
    getOpenVaultRoot: () => vault,
    getPlatform: () => platform,
    assertVaultWritable: async () => undefined,
    getExifTool: () => undefined,
    listArtworks: () => artworks,
    listEvents: () => [],
    listStacks: () => stacks,
    getArtistProfile: () => ({
      artistName: 'Marcel Broodthaers',
      email: 'canary-contact@example.invalid',
    }),
    getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
  } as unknown as ArchiveService);
}

function readKit(): Map<string, Buffer> {
  const dir = websiteKitPath(vault);
  const files = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => fs.statSync(path.join(dir, name)).isFile())
    .sort();
  return new Map(files.map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}

describe('website kit export', () => {
  it('writes the kit format with only public, flagged content', async () => {
    const result = await serviceFor(
      [artwork(1), artwork(2, 'CANARY_UNFLAGGED')],
      [stack(1, true), stack(2, false)],
    ).export();

    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit();
    const names = [...kit.keys()];
    expect(names).toHaveLength(4);
    expect(names).toEqual(
      expect.arrayContaining(['README-FOR-AI.md', 'catalogue.json', 'works/INV-0001.md']),
    );
    const image = names.find((n) => /^images\/sh_[0-9a-f]{16}\.jpg$/.test(n))!;

    const catalogue = JSON.parse(kit.get('catalogue.json')!.toString());
    expect(catalogue.works[0]).toMatchObject({
      title: 'Example work 1',
      year: '1968',
      // The snapshot renders medium in its canonical lowercase form.
      medium: 'oil on canvas',
      dimensions: '40 x 30 cm',
      images: [
        {
          file: image,
          width: 64,
          height: 48,
          caption: 'Front view',
          description: 'Public photo text',
        },
      ],
    });

    const everything = Buffer.concat([...kit.values()]).toString('latin1');
    for (const secret of ['CANARY', 'canary-contact', tmp]) {
      expect(everything).not.toContain(secret);
    }
    const meta = await sharp(kit.get(image)!).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });

  it('gives identical bytes for identical input in any order', async () => {
    const works = [artwork(1), artwork(2)];
    const stacks = [stack(1, true), stack(2, true)];
    await serviceFor(works, stacks, 'cache-a').export();
    const first = readKit();
    await serviceFor([...works].reverse(), [...stacks].reverse(), 'cache-b').export();
    expect(readKit()).toEqual(first);
  });

  it.each([
    ['a missing photo', { rawFsPath: '/nonexistent/photo_web.jpg' }],
    ['a cloud-only photo', { isDataless: true }],
  ])('keeps the previous kit when the export meets %s', async (_label, broken) => {
    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const before = readKit();

    await expect(
      serviceFor([artwork(1), artwork(2)], [stack(1, true), stack(2, true, broken)]).export(),
    ).rejects.toThrow(/website files were not created/);

    expect(readKit()).toEqual(before);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
  });

  it('refuses to replace a folder holding files TEKA did not make', async () => {
    const service = serviceFor([artwork(1)], [stack(1, true)]);
    await service.export();
    const own = path.join(websiteKitPath(vault), 'images', 'my-own.jpg');
    fs.writeFileSync(own, 'mine');

    await expect(service.export()).rejects.toThrow(/images\/my-own\.jpg/);
    expect(fs.readFileSync(own, 'utf8')).toBe('mine');
  });

  it('exports an empty set, replacing an earlier kit', async () => {
    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const result = await serviceFor([], []).export();

    expect(result).toMatchObject({ workCount: 0, imageCount: 0 });
    expect([...readKit().keys()]).toEqual(['README-FOR-AI.md', 'catalogue.json']);
  });

  it('exports 500 works', async () => {
    const numbers = Array.from({ length: 500 }, (_, i) => i + 1);
    const result = await serviceFor(
      numbers.map((n) => artwork(n)),
      numbers.map((n) => stack(n, true)),
    ).export();

    expect(result).toMatchObject({ workCount: 500, imageCount: 500 });
    expect(readKit().size).toBe(1002);
  }, 120_000);

  it('aborts without cross-vault writes when the vault switches during assertVaultWritable', async () => {
    const vaultIdA = '11111111-1111-4111-8111-111111111111';
    const vaultIdB = '22222222-2222-4222-8222-222222222222';
    const vaultB = path.join(tmp, 'vault-b');
    fs.mkdirSync(path.join(vault, '.teka'), { recursive: true });
    fs.writeFileSync(path.join(vault, '.teka', 'vault.json'), JSON.stringify({ vaultId: vaultIdA }));
    fs.mkdirSync(path.join(vaultB, '.teka'), { recursive: true });
    fs.writeFileSync(path.join(vaultB, '.teka', 'vault.json'), JSON.stringify({ vaultId: vaultIdB }));

    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const beforeA = readKit();

    let activeRoot = vault;
    let activeId = vaultIdA;
    let currentWorks = [artwork(1)];
    let currentStacks = [stack(1, true)];

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmp, 'cache-switch'),
      configBaseDirOverride: path.join(tmp, 'config'),
    });
    const service = new WebsiteService({
      getOpenVaultRoot: () => activeRoot,
      getOpenVaultId: () => activeId,
      getPlatform: () => platform,
      assertVaultWritable: async () => {
        activeRoot = vaultB;
        activeId = vaultIdB;
        currentWorks = [artwork(2, 'Vault B work')];
        currentStacks = [stack(2, true)];
      },
      getExifTool: () => undefined,
      listArtworks: () => currentWorks,
      listEvents: () => [],
      listStacks: () => currentStacks,
      getArtistProfile: () => ({ artistName: 'Marcel Broodthaers' }),
      getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
    } as unknown as ArchiveService);

    await expect(service.export()).rejects.toThrow(/open vault changed/i);
    expect(readKit()).toEqual(beforeA);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
    expect(fs.existsSync(path.join(vaultB, '_exports'))).toBe(false);
  });

  it('rolls back the previous kit if the vault switches or changes vaultId right before the final rename', async () => {
    const vaultIdA = '11111111-1111-4111-8111-111111111111';
    const vaultIdB = '22222222-2222-4222-8222-222222222222';
    const vaultB = path.join(tmp, 'vault-b');
    fs.mkdirSync(path.join(vault, '.teka'), { recursive: true });
    fs.writeFileSync(path.join(vault, '.teka', 'vault.json'), JSON.stringify({ vaultId: vaultIdA }));
    fs.mkdirSync(path.join(vaultB, '.teka'), { recursive: true });
    fs.writeFileSync(path.join(vaultB, '.teka', 'vault.json'), JSON.stringify({ vaultId: vaultIdB }));

    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const beforeA = readKit();

    let activeRoot = vault;
    let activeId = vaultIdA;
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmp, 'cache-rename-switch'),
      configBaseDirOverride: path.join(tmp, 'config'),
    });
    const makeService = () =>
      new WebsiteService({
        getOpenVaultRoot: () => activeRoot,
        getOpenVaultId: () => activeId,
        getPlatform: () => platform,
        assertVaultWritable: async () => undefined,
        getExifTool: () => undefined,
        listArtworks: () => [artwork(1), artwork(2)],
        listEvents: () => [],
        listStacks: () => [stack(1, true), stack(2, true)],
        getArtistProfile: () => ({ artistName: 'Marcel Broodthaers' }),
        getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
      } as unknown as ArchiveService);

    const realRename = fs.promises.rename.bind(fs.promises);
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (String(to).includes('.website-previous-')) {
        activeRoot = vaultB;
        activeId = vaultIdB;
      }
    });

    await expect(makeService().export()).rejects.toThrow(/open vault changed/i);
    expect(readKit()).toEqual(beforeA);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
    expect(fs.existsSync(path.join(vaultB, '_exports'))).toBe(false);

    // Also verify an in-place vault.json vaultId change right before the final swap rolls back.
    activeRoot = vault;
    activeId = vaultIdA;
    renameSpy.mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (String(to).includes('.website-previous-')) {
        fs.writeFileSync(path.join(vault, '.teka', 'vault.json'), JSON.stringify({ vaultId: vaultIdB }));
      }
    });

    await expect(makeService().export()).rejects.toThrow(/open vault changed/i);
    expect(readKit()).toEqual(beforeA);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
  });

  it('preserves the previous kit and cleans up staging when copyFile fails after writing begins', async () => {
    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const before = readKit();

    vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(
      Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }),
    );

    await expect(
      serviceFor([artwork(1), artwork(2)], [stack(1, true), stack(2, true)]).export(),
    ).rejects.toThrow(/previous export is unchanged/);

    expect(readKit()).toEqual(before);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
  });

  it('rolls back the previous kit when the final rename swap fails', async () => {
    await serviceFor([artwork(1)], [stack(1, true)]).export();
    const before = readKit();

    const realRename = fs.promises.rename.bind(fs.promises);
    const kitDir = websiteKitPath(vault);
    let retired = false;
    let swapFailed = false;
    let rolledBack = false;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      const fromStr = String(from);
      const toStr = String(to);
      if (fromStr === kitDir && toStr.includes('.website-previous-')) {
        retired = true;
      } else if (fromStr.includes('.website-new-') && toStr === kitDir) {
        swapFailed = true;
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      } else if (fromStr.includes('.website-previous-') && toStr === kitDir) {
        rolledBack = true;
      }
      return realRename(from, to);
    });

    await expect(
      serviceFor([artwork(1), artwork(2)], [stack(1, true), stack(2, true)]).export(),
    ).rejects.toThrow(/previous export is unchanged/);

    expect({ retired, swapFailed, rolledBack }).toEqual({
      retired: true,
      swapFailed: true,
      rolledBack: true,
    });
    expect(readKit()).toEqual(before);
    expect(fs.readdirSync(path.join(vault, '_exports'))).toEqual(['website']);
  });
});
