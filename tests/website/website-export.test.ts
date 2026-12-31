import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { deriveShotId } from '../../src/core/portfolio/ids';
import { createDefaultMaster, createDefaultVersion } from '../../src/core/portfolio/schema';
import {
  createVersion,
  portfolioDirPath,
  portfolioMasterPath,
  portfolioVersionPath,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import { computePdq, formatAssetPdq } from '../../src/core/provenance/pdq';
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
      creators: ['Marcel Broodthaers'],
      images: [
        {
          id: image.slice('images/'.length, -'.jpg'.length),
          title: null,
          file: image,
          width: 64,
          height: 48,
          caption: 'Front view',
          description: 'Public photo text',
        },
      ],
    });
    expect(catalogue.version).toBe(2);
    expect(catalogue.files).toEqual(names);
    expect(kit.get('works/INV-0001.md')!.toString()).toContain('- Artist: Marcel Broodthaers');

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

  /** Rewrites the kit's catalogue, as an older TEKA or a damaged sync would have left it. */
  function editCatalogue(edit: (catalogue: Record<string, unknown>) => void): void {
    const file = path.join(websiteKitPath(vault), 'catalogue.json');
    const catalogue = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    edit(catalogue);
    fs.writeFileSync(file, JSON.stringify(catalogue));
  }

  const twoWorks = () =>
    serviceFor([artwork(1), artwork(2)], [stack(1, true), stack(2, true)]);

  it.each([1, 2])('replaces a version %i kit after a work is removed', async (version) => {
    await twoWorks().export();
    if (version === 1) {
      editCatalogue((catalogue) => {
        catalogue.version = 1;
        delete catalogue.files;
      });
    }

    await serviceFor([artwork(1)], [stack(1, true)]).export();

    const kit = readKit();
    const catalogue = JSON.parse(kit.get('catalogue.json')!.toString());
    expect(catalogue.version).toBe(2);
    expect(catalogue.files).toEqual([...kit.keys()]);
    expect(kit.has('works/INV-0002.md')).toBe(false);
  });

  it('recognises a file in a new folder once the kit lists it', async () => {
    await twoWorks().export();
    const extra = path.join(websiteKitPath(vault), 'extra');
    fs.mkdirSync(extra);
    fs.writeFileSync(path.join(extra, 'more.json'), '{}');
    editCatalogue((catalogue) => {
      (catalogue.files as string[]).push('extra/more.json');
    });

    await twoWorks().export();

    expect(fs.existsSync(extra)).toBe(false);
  });

  it.each([
    ['no file list', { files: undefined }],
    ['a damaged file list', { files: 'catalogue.json' }],
    ['only unsafe paths', { files: ['../catalogue.json', '/catalogue.json'] }],
    ['a damaged work list', { version: 1, works: 5 }],
  ])('leaves the folder alone when the catalogue has %s', async (_label, damage) => {
    await twoWorks().export();
    editCatalogue((catalogue) => Object.assign(catalogue, damage));
    const before = readKit();

    await expect(twoWorks().export()).rejects.toThrow(/did not replace your website files/);
    expect(readKit()).toEqual(before);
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

function photoStack(
  invNo: string,
  shotSuffix: string,
  opts: {
    destinations?: string[];
    caption?: string;
    description?: string;
    imageDataHash?: string;
    originalDocumentId?: string;
    file?: Partial<FileRecord>;
  } = {},
): ImageStack {
  const imageDataHash = opts.imageDataHash ?? `hash-${shotSuffix}`;
  const record = {
    fileId: `f-${shotSuffix}`,
    shotKey: `shot-${shotSuffix}`,
    rawFsPath: source,
    canonicalNfcPath: source,
    relativeNfcPath: `${shotSuffix}_web.jpg`,
    parentDirNfc: vault,
    logicalParentDirNfc: vault,
    fileNameNfc: `${shotSuffix}_web.jpg`,
    extension: '.jpg',
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 64,
    pixelHeight: 48,
    stSize: 100,
    stMtimeMs: 1,
    isDataless: false,
    imageDataHash,
    headTailHash: null,
    xmpDocId: null,
    stackOrder: null,
    metadataJson: null,
    ...opts.file,
  } as FileRecord;
  return {
    shotKey: record.shotKey,
    baseName: shotSuffix,
    logicalParentDirNfc: vault,
    assetRole: 'work_stack',
    files: [record],
    parsed: {},
    metadata: {
      destinations: opts.destinations ?? ['website'],
      artworks: [{ invNo }],
      shotNote: 'CANARY_NOTE',
      shotDescription: opts.description ?? `Public description ${shotSuffix}`,
      captionExtra: opts.caption ?? `View ${shotSuffix}`,
      ...(opts.originalDocumentId
        ? { derivedFrom: { originalDocumentId: opts.originalDocumentId } }
        : {}),
    } as unknown as DualLayerMetadata,
  } as unknown as ImageStack;
}

describe('portfolio hidden/excluded photos', () => {
  it('excludes Master-excluded photos from images/, catalogue.json, and Markdown without broadening publishing', async () => {
    const works = [artwork(1), artwork(2), artwork(3, 'CANARY_PORTFOLIO_ONLY')];
    const stackA = photoStack('INV-0001', 'a', {
      caption: 'CANARY_HIDDEN_CAPTION',
      description: 'CANARY_HIDDEN_DESC',
    });
    const stackB = photoStack('INV-0001', 'b', {
      caption: 'Visible B caption',
      description: 'Visible B description',
    });
    const stackC = photoStack('INV-0002', 'c', {
      caption: 'Visible C caption',
      description: 'Visible C description',
    });
    const stackPortfolioOnly = photoStack('INV-0003', 'p', {
      destinations: ['portfolio'],
      caption: 'CANARY_PORTFOLIO_ONLY_CAPTION',
    });

    const shotIdA = deriveShotId([{ imageDataHash: 'hash-a' }])!;
    const shotIdB = deriveShotId([{ imageDataHash: 'hash-b' }])!;
    const shotIdC = deriveShotId([{ imageDataHash: 'hash-c' }])!;

    saveMaster(vault, { ...createDefaultMaster(), excludedShots: [shotIdA] });

    const result = await serviceFor(works, [stackA, stackB, stackC, stackPortfolioOnly]).export();
    expect(result).toMatchObject({ workCount: 2, imageCount: 2 });

    const kit = readKit();
    const names = [...kit.keys()];
    expect(names).toEqual(
      [
        'README-FOR-AI.md',
        'catalogue.json',
        `images/${shotIdB}.jpg`,
        `images/${shotIdC}.jpg`,
        'works/INV-0001.md',
        'works/INV-0002.md',
      ].sort(),
    );
    expect(kit.has(`images/${shotIdA}.jpg`)).toBe(false);
    expect(kit.has('works/INV-0003.md')).toBe(false);

    const catalogue = JSON.parse(kit.get('catalogue.json')!.toString());
    expect(catalogue.works.map((w: { id: string }) => w.id)).toEqual(['INV-0001', 'INV-0002']);
    expect(catalogue.works[0].images).toHaveLength(1);
    expect(catalogue.works[0].images[0]).toMatchObject({
      file: `images/${shotIdB}.jpg`,
      caption: 'Visible B caption',
      description: 'Visible B description',
    });
    expect(catalogue.works[1].images).toHaveLength(1);
    expect(catalogue.works[1].images[0].file).toBe(`images/${shotIdC}.jpg`);

    const work1Md = kit.get('works/INV-0001.md')!.toString();
    expect(work1Md).toContain(`../images/${shotIdB}.jpg`);
    expect(work1Md).not.toContain(shotIdA);
    const work2Md = kit.get('works/INV-0002.md')!.toString();
    expect(work2Md).toContain(`../images/${shotIdC}.jpg`);

    const everything = Buffer.concat([...kit.values()]).toString('latin1');
    for (const secret of [
      'CANARY',
      'CANARY_HIDDEN_CAPTION',
      'CANARY_HIDDEN_DESC',
      'CANARY_PORTFOLIO_ONLY',
      'canary-contact',
      tmp,
    ]) {
      expect(everything).not.toContain(secret);
    }

    for (const imagePath of [`images/${shotIdB}.jpg`, `images/${shotIdC}.jpg`]) {
      const meta = await sharp(kit.get(imagePath)!).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
    }
  });

  it('leaves the kit byte-identical when Versions hide or reorder photos and works', async () => {
    const works = [artwork(1), artwork(2)];
    const stacks = [photoStack('INV-0001', 'a'), photoStack('INV-0002', 'b')];
    const shotIdA = deriveShotId([{ imageDataHash: 'hash-a' }])!;
    saveMaster(vault, createDefaultMaster());
    const service = serviceFor(works, stacks);
    await service.export();
    const before = readKit();

    saveVersion(vault, {
      ...createDefaultVersion('full-portfolio', 'Full portfolio'),
      hiddenShots: [shotIdA],
      order: ['INV-0002', 'INV-0001'],
    });
    createVersion(vault, {
      id: 'example-gallery',
      name: 'Example Gallery',
      hiddenShots: [shotIdA],
    });

    expect(await service.export()).toMatchObject({ workCount: 2, imageCount: 2 });
    expect(readKit()).toEqual(before);
  });

  it('lists works in Master order, then unlisted works, and keeps the photo order', async () => {
    const works = [
      { ...artwork(1), year: '1964' },
      { ...artwork(2), year: '1968' },
      { ...artwork(3), year: '1972' },
      { ...artwork(4), year: '1970' },
    ];
    const stacks = [
      photoStack('INV-0001', 'a', { file: { stackOrder: 2 } }),
      photoStack('INV-0001', 'b', { file: { stackOrder: 1 } }),
      photoStack('INV-0002', 'c'),
      photoStack('INV-0003', 'd'),
      photoStack('INV-0004', 'e'),
    ];
    const listed = async (): Promise<string[][]> => {
      await serviceFor(works, stacks).export();
      const catalogue = JSON.parse(readKit().get('catalogue.json')!.toString());
      return catalogue.works.map((w: { id: string; images: { id: string }[] }) => [
        w.id,
        ...w.images.map((i) => i.id),
      ]);
    };

    const newestFirst = await listed();
    expect(newestFirst.map(([id]) => id)).toEqual(['INV-0003', 'INV-0004', 'INV-0002', 'INV-0001']);

    saveMaster(vault, { ...createDefaultMaster(), order: ['INV-0001', 'INV-9999', 'INV-0002'] });
    const ordered = await listed();
    expect(ordered.map(([id]) => id)).toEqual(['INV-0001', 'INV-0002', 'INV-0003', 'INV-0004']);
    expect(ordered[0]).toEqual(newestFirst[3]);
  });

  it('removes a newly hidden photo from the kit folder on re-export', async () => {
    const works = [artwork(1)];
    const stackA = photoStack('INV-0001', 'a');
    const stackB = photoStack('INV-0001', 'b');
    const shotIdA = deriveShotId([{ imageDataHash: 'hash-a' }])!;
    const shotIdB = deriveShotId([{ imageDataHash: 'hash-b' }])!;

    const service = serviceFor(works, [stackA, stackB]);
    const first = await service.export();
    expect(first).toMatchObject({ workCount: 1, imageCount: 2 });
    expect(readKit().has(`images/${shotIdA}.jpg`)).toBe(true);

    saveMaster(vault, { ...createDefaultMaster(), excludedShots: [shotIdA] });
    const second = await service.export();
    expect(second).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit();
    expect(kit.has(`images/${shotIdA}.jpg`)).toBe(false);
    expect(kit.has(`images/${shotIdB}.jpg`)).toBe(true);
    expect(kit.get('works/INV-0001.md')!.toString()).not.toContain(shotIdA);
  });

  it('exports cleanly when a work’s only photo is hidden, even if cloud-only or missing', async () => {
    const works = [artwork(1), artwork(2)];
    const hiddenCloud = photoStack('INV-0001', 'cloud-hidden', {
      file: { isDataless: true, rawFsPath: '/nonexistent/cloud_web.jpg' },
    });
    const visible = photoStack('INV-0002', 'visible');
    const shotIdHidden = deriveShotId([{ imageDataHash: 'hash-cloud-hidden' }])!;
    const shotIdVisible = deriveShotId([{ imageDataHash: 'hash-visible' }])!;

    saveMaster(vault, { ...createDefaultMaster(), excludedShots: [shotIdHidden] });

    const result = await serviceFor(works, [hiddenCloud, visible]).export();
    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit();
    expect(kit.has(`images/${shotIdHidden}.jpg`)).toBe(false);
    expect(kit.has(`images/${shotIdVisible}.jpg`)).toBe(true);

    const catalogue = JSON.parse(kit.get('catalogue.json')!.toString());
    expect(catalogue.works.map((w: { id: string }) => w.id)).toEqual(['INV-0002']);
    expect(kit.has('works/INV-0001.md')).toBe(false);
  });

  it('keeps retouched hidden photos excluded via Master.shotRefs originalDocumentIds and PDQ anchors', async () => {
    // Build a textured synthetic image so PDQ quality exceeds the anchor threshold.
    const texturedPath = path.join(vault, 'textured_web.jpg');
    const width = 256;
    const height = 256;
    const rgb = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 3;
        const checker = ((x >> 4) ^ (y >> 4)) & 1 ? 220 : 35;
        rgb[idx] = Math.min(255, checker + (x % 32));
        rgb[idx + 1] = Math.min(255, (checker + y) % 256);
        rgb[idx + 2] = Math.min(255, (x * 3 + y * 5) % 256);
      }
    }
    await sharp(rgb, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 92 })
      .toFile(texturedPath);

    const { data: pdqRgb, info } = await sharp(texturedPath)
      .rotate()
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColorspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pdqResult = computePdq(pdqRgb, info.width, info.height);
    expect(pdqResult.quality).toBeGreaterThanOrEqual(30);
    const pdqHex = formatAssetPdq(pdqResult.bits, pdqResult.quality).split(':')[0]!;

    const origShotByDoc = deriveShotId([{ imageDataHash: 'before-retouch-doc' }])!;
    const origShotByPdq = deriveShotId([{ imageDataHash: 'before-retouch-pdq' }])!;
    const visibleShot = deriveShotId([{ imageDataHash: 'visible-untouched' }])!;

    saveMaster(vault, {
      ...createDefaultMaster(),
      excludedShots: [origShotByDoc, origShotByPdq],
      shotRefs: {
        [origShotByDoc]: { originalDocumentIds: ['orig-doc-1'] },
        [origShotByPdq]: { pdqHashes: [pdqHex] },
      },
    });

    const retouchedByDoc = photoStack('INV-0001', 'retouched-doc', {
      imageDataHash: 'after-retouch-doc',
      originalDocumentId: 'orig-doc-1',
    });
    const retouchedByPdq = photoStack('INV-0001', 'retouched-pdq', {
      imageDataHash: 'after-retouch-pdq',
      file: { rawFsPath: texturedPath, canonicalNfcPath: texturedPath },
    });
    const untouched = photoStack('INV-0002', 'untouched', {
      imageDataHash: 'visible-untouched',
    });

    const result = await serviceFor(
      [artwork(1), artwork(2)],
      [retouchedByDoc, retouchedByPdq, untouched],
    ).export();
    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });

    const kit = readKit();
    expect(kit.has(`images/${visibleShot}.jpg`)).toBe(true);
    expect(kit.has(`images/${origShotByDoc}.jpg`)).toBe(false);
    expect(kit.has(`images/${origShotByPdq}.jpg`)).toBe(false);
    const catalogue = JSON.parse(kit.get('catalogue.json')!.toString());
    expect(catalogue.works.map((w: { id: string }) => w.id)).toEqual(['INV-0002']);
    expect(catalogue.works[0].images.map((i: { file: string }) => i.file)).toEqual([
      `images/${visibleShot}.jpg`,
    ]);
  });

  it('never creates .teka/portfolios and fails closed on corrupt Portfolio files', async () => {
    expect(fs.existsSync(portfolioDirPath(vault))).toBe(false);
    const service = serviceFor([artwork(1)], [photoStack('INV-0001', 'a')]);

    await service.export();
    expect(fs.existsSync(portfolioDirPath(vault))).toBe(false);
    const before = readKit();

    // Corrupt master.json -> fails closed with plain-English error and preserves previous kit.
    fs.mkdirSync(path.dirname(portfolioMasterPath(vault)), { recursive: true });
    fs.writeFileSync(portfolioMasterPath(vault), '{not valid json', 'utf8');
    await expect(service.export()).rejects.toThrow(/Portfolio settings.*damaged/i);
    expect(readKit()).toEqual(before);

    // Versions are not read, so a damaged version file does not stop the export.
    fs.rmSync(portfolioMasterPath(vault), { force: true });
    saveMaster(vault, createDefaultMaster());
    const versionFile = portfolioVersionPath(vault, 'full-portfolio');
    fs.mkdirSync(path.dirname(versionFile), { recursive: true });
    fs.writeFileSync(versionFile, '{also broken', 'utf8');
    await service.export();
    expect(readKit()).toEqual(before);
  });
});

describe('per-photo Website marks and works left out', () => {
  const photo = (
    invNo: string,
    name: string,
    marked: boolean,
    file: Partial<FileRecord> = {},
  ): ImageStack =>
    photoStack(invNo, name, { destinations: marked ? ['website'] : ['portfolio'], file });

  it('exports exactly the one marked photo of three', async () => {
    const result = await serviceFor(
      [artwork(1)],
      [
        photo('INV-0001', 'a', false),
        photo('INV-0001', 'b', true),
        photo('INV-0001', 'c', false),
      ],
    ).export();

    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit();
    const shotIdB = deriveShotId([{ imageDataHash: 'hash-b' }])!;
    expect([...kit.keys()].filter((n) => n.startsWith('images/'))).toEqual([
      `images/${shotIdB}.jpg`,
    ]);
    const everything = Buffer.concat([...kit.values()]).toString('latin1');
    expect(everything).not.toContain('View a');
    expect(everything).not.toContain('View c');
  });

  it('removes the text and images of a left-out work on re-export', async () => {
    const works = [artwork(1), artwork(2, 'CANARY_LEFT_OUT')];
    const stacks = [photo('INV-0001', 'a', true), photo('INV-0002', 'b', true)];
    await serviceFor(works, stacks).export();
    expect(readKit().has('works/INV-0002.md')).toBe(true);

    saveMaster(vault, { ...createDefaultMaster(), excludedWorks: ['INV-0002'] });
    const result = await serviceFor(works, stacks).export();

    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit();
    const shotIdB = deriveShotId([{ imageDataHash: 'hash-b' }])!;
    expect(kit.has('works/INV-0002.md')).toBe(false);
    expect(kit.has(`images/${shotIdB}.jpg`)).toBe(false);
    expect(Buffer.concat([...kit.values()]).toString('latin1')).not.toContain('CANARY_LEFT_OUT');
  });

  it('ignores cloud-only photos that would not be published', async () => {
    saveMaster(vault, { ...createDefaultMaster(), excludedWorks: ['INV-0002'] });
    const result = await serviceFor(
      [artwork(1), artwork(2)],
      [
        photo('INV-0001', 'a', true),
        photo('INV-0001', 'b', false, { isDataless: true }),
        photo('INV-0002', 'c', true, { isDataless: true }),
      ],
    ).export();

    expect(result).toMatchObject({ workCount: 1, imageCount: 1 });
  });

  it('stops when the only marked photo of a work is cloud-only', async () => {
    await expect(
      serviceFor([artwork(1)], [photo('INV-0001', 'a', true, { isDataless: true })]).export(),
    ).rejects.toThrow(/stored in the cloud/);
  });
});
