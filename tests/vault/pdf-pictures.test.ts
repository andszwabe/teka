import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { asShown, runPdfPictureJob } from '../../src/core/documents/pictures';
import { withoutPickedPictures } from '../../src/core/documents/pictures-store';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { collectCatalogueInput } from '../../src/electron/portfolio/catalogue-input';
import { emptyExhibitionDetails } from '../../src/shared/exhibitions';
import type { DualLayerMetadata, ImageStack } from '../../src/shared/types';
import { syntheticPicturePdf } from '../helpers/synthetic-picture-pdf';

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** 60 × 40, every pixel different, so turned or swapped pixels show. */
const gradient = Buffer.alloc(60 * 40 * 3);
for (let y = 0; y < 40; y += 1) {
  for (let x = 0; x < 60; x += 1) gradient.set([x * 4, y * 6, 90], (y * 60 + x) * 3);
}
const flat = Buffer.alloc(30 * 30 * 3, 200);

const PDF = syntheticPicturePdf(
  [
    { width: 60, height: 40, data: gradient },
    { width: 30, height: 30, data: flat },
  ],
  [
    {
      place: [
        { picture: 0, matrix: [90, 0, 0, 60, 20, 40] },
        { picture: 1, matrix: [40, 0, 0, 40, 60, 60] },
      ],
    },
    { place: [{ picture: 0, matrix: [90, 0, 0, 60, 20, 40] }], rotate: 90 },
  ],
);

describe('picking pictures from a PDF (F-022)', () => {
  let tmp: string;
  let artist: string;
  let curator: string;
  let service: ArchiveService;
  let documentId: string;
  const services: ArchiveService[] = [];

  function newService(machine: string): ArchiveService {
    const base = createDefaultPlatformAdapter();
    const platform: PlatformAdapter = Object.assign(Object.create(base), {
      getCacheBaseDir: () => path.join(tmp, machine, 'cache'),
      getDataBaseDir: () => path.join(tmp, machine, 'data'),
      getConfigBaseDir: () => path.join(tmp, machine, 'config'),
    });
    const created = new ArchiveService(platform);
    services.push(created);
    return created;
  }

  const media = (): string[] =>
    (fs.readdirSync(curator, { recursive: true }) as string[]).filter(
      (f) => /\.(png|jpg)$/i.test(f) && !f.startsWith('.teka'),
    );
  const save = (picks: { page: number; index: number }[]) =>
    service.savePagePictures({ documentId, artistName: 'Marcel Broodthaers', picks });

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-pictures-'));
    artist = path.join(tmp, 'artist');
    curator = path.join(tmp, 'curator');
    for (const dir of [artist, curator]) fs.mkdirSync(dir);
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();
    service = newService('curator-machine');
    await service.addVault({ path: curator });
    const state = await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    const file = path.join(tmp, 'Catalogue.pdf');
    fs.writeFileSync(file, PDF);
    await service.addDocuments(state.archives![0].archiveId, [file]);
    documentId = (await service.listDocuments(state.archives![0].archiveId))[0].documentId;
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('lists the pictures of a page in painting order with their own size', async () => {
    expect(await service.listPagePictures(documentId, 1)).toMatchObject({
      pictures: [
        { index: 0, width: 60, height: 40 },
        { index: 1, width: 30, height: 30 },
      ],
      unsupported: 0,
    });
  });

  it('saves the exact pixels as an untitled work by the artist, with no credit', async () => {
    const pdf = path.join(curator, '_documents', 'Catalogue.pdf');
    const before = sha(pdf);
    const artistBefore = fs.readdirSync(artist, { recursive: true }).sort();

    expect(await save([{ page: 1, index: 0 }])).toEqual({
      saved: 1,
      alreadySaved: 0,
      unsupported: 0,
    });

    const master = media().find((f) => f.endsWith('.png'))!;
    const pixels = await sharp(path.join(curator, master)).removeAlpha().raw().toBuffer();
    expect(pixels.equals(gradient)).toBe(true);
    const works = service.listArtworks();
    expect(works).toMatchObject([{ title: 'untitled', creator: 'Marcel Broodthaers' }]);
    const metadata = service
      .listStacks({})
      .flatMap((s) => s.files)
      .map((f) => JSON.parse(f.metadataJson ?? '{}'));
    for (const m of metadata) {
      expect(m.credit || null).toBeNull();
      expect(m.copyright || null).toBeNull();
      expect(m.photographer || null).toBeNull();
    }
    const record = fs.readdirSync(path.join(curator, '.teka', 'pdf-pictures'));
    expect(
      JSON.parse(fs.readFileSync(path.join(curator, '.teka', 'pdf-pictures', record[0]), 'utf8')),
    ).toMatchObject({ documentId, page: 1, documentSha256: before });
    expect(sha(pdf)).toBe(before);
    expect(fs.readdirSync(artist, { recursive: true }).sort()).toEqual(artistBefore);
  });

  it('finds the work again instead of saving it twice', async () => {
    await save([{ page: 1, index: 0 }]);
    const files = media().sort();
    expect(await save([{ page: 1, index: 0 }])).toMatchObject({ saved: 0, alreadySaved: 1 });
    expect(media().sort()).toEqual(files);
    expect(await save([{ page: 1, index: 1 }])).toMatchObject({ saved: 1 });
    expect(service.listArtworks()).toHaveLength(2);
  });

  it('makes one work of the same picture picked twice in one save', async () => {
    const pick = { page: 1, index: 0 };
    expect(await save([pick, pick])).toEqual({ saved: 1, alreadySaved: 1, unsupported: 0 });
    expect(service.listArtworks()).toHaveLength(1);
  });

  it('stands a picture from a turned page the way the page shows it', async () => {
    await save([{ page: 2, index: 0 }]);
    const master = media().find((f) => f.endsWith('.png'))!;
    const meta = await sharp(path.join(curator, master)).metadata();
    expect([meta.width, meta.height]).toEqual([40, 60]);
    const turned = await sharp(gradient, { raw: { width: 60, height: 40, channels: 3 } })
      .rotate(90)
      .raw()
      .toBuffer();
    expect((await sharp(path.join(curator, master)).removeAlpha().raw().toBuffer()).equals(turned)).toBe(
      true,
    );
  });

  it('mirrors and turns whole pixels, and leaves other angles alone', () => {
    const two = { width: 2, height: 1, channels: 1 as const, data: new Uint8Array([1, 2]) };
    expect([...asShown(two, [2, 0, 0, -1, 0, 0]).data]).toEqual([1, 2]);
    expect([...asShown(two, [-2, 0, 0, -1, 0, 0]).data]).toEqual([2, 1]);
    expect(asShown(two, [1, 1, 1, -1, 0, 0])).toBe(two);
  });

  it('keeps picked pictures out of Portfolio and lets an exhibition take them', async () => {
    await save([{ page: 1, index: 0 }]);
    const catalogue = await collectCatalogueInput(service, curator);
    expect(catalogue.artworks).toEqual([]);
    expect(catalogue.stacks).toEqual([]);
    expect(catalogue.files).toEqual([]);

    const [work] = service.listExhibitionChoices().works;
    await service.createExhibition({
      ...emptyExhibitionDetails(),
      title: 'Example show',
      attachments: [{ kind: 'work', ...work }],
    });
    expect(service.listExhibitions().exhibitions[0].attachmentStates).toMatchObject([
      { found: true },
    ]);
  });

  /** The normal metadata save, on the master and on the web copy, which are stacks of their own. */
  const changePicked = async (change: (meta: DualLayerMetadata) => DualLayerMetadata) => {
    for (const { shotKey, metadata } of service.listStacks({})) {
      await service.saveStackMetadata(shotKey, change(metadata!));
    }
  };
  const toView = (meta: DualLayerMetadata): DualLayerMetadata => ({
    ...meta,
    assetType: 'view',
    artworks: [],
  });
  const toOtherWork = (meta: DualLayerMetadata): DualLayerMetadata => ({
    ...meta,
    artworks: [{ ...meta.artworks[0], invNo: 'EXAMPLE-OTHER-1' }],
  });
  const worksShown = (): string[] =>
    service.listStacks({}).flatMap((s) => s.metadata?.artworks.map((a) => a.invNo) ?? []);

  it.each([
    ['an exhibition view with no works', toView, []],
    ['a picture of another work', toOtherWork, ['EXAMPLE-OTHER-1']],
  ])('keeps a picked picture out after it becomes %s', async (_name, change, invNos) => {
    await save([{ page: 1, index: 0 }]);
    await changePicked(change);
    expect([...new Set(worksShown())]).toEqual(invNos);

    const expectKeptOut = async () => {
      const catalogue = await collectCatalogueInput(service, curator);
      expect(catalogue.stacks).toEqual([]);
      expect(catalogue.files).toEqual([]);
      expect(catalogue.artworks).toEqual([]);
    };
    await expectKeptOut();
    await service.close();
    service = newService('curator-machine');
    await service.openArchive(curator);
    await service.rescanArchive();
    await expectKeptOut();
  });

  it('still filters by work number when a record has no file identity', async () => {
    await save([{ page: 1, index: 0 }]);
    const dir = path.join(curator, '.teka', 'pdf-pictures');
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete record.imageDataHashes;
    fs.writeFileSync(file, JSON.stringify(record));
    const catalogue = await collectCatalogueInput(service, curator);
    expect(catalogue.stacks).toEqual([]);
    expect(catalogue.artworks).toEqual([]);
  });

  it("keeps the owner's own photo that also shows a picked work", async () => {
    await save([{ page: 1, index: 0 }]);
    const [picked] = service.listStacks({});
    const own: ImageStack = {
      ...picked,
      shotKey: 'own-view',
      files: picked.files.map((f) => ({ ...f, imageDataHash: 'own-content' })),
    };
    const input = { artworks: service.listArtworks(), stacks: [picked, own] };
    expect(withoutPickedPictures(curator, input).stacks).toEqual([]);
    const shared: ImageStack = {
      ...own,
      metadata: {
        ...own.metadata!,
        artworks: [
          ...own.metadata!.artworks,
          { ...own.metadata!.artworks[0], invNo: 'EXAMPLE-OWN-1' },
        ],
      },
    };
    expect(withoutPickedPictures(curator, { ...input, stacks: [picked, shared] }).stacks).toEqual([
      shared,
    ]);
  });

  it('stops on a protected, malformed or oversized PDF', async () => {
    const list = (data: Uint8Array) => runPdfPictureJob({ kind: 'list', data, page: 1 });
    await expect(list(Buffer.from('%PDF-1.7\nnot a document'))).rejects.toThrow(/could not read/);
    const locked = Buffer.from(
      PDF.toString('latin1').replace(
        '/Root',
        `/Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> >> /ID [<00><00>] /Root`,
      ),
      'latin1',
    );
    await expect(list(locked)).rejects.toThrow(/password/);
    await expect(list(new Uint8Array(200 * 1024 * 1024 + 1))).rejects.toThrow(/too large/);
    expect(media()).toEqual([]);
  });

  it('saves nothing while the artist archive is shown', async () => {
    await service.openLinkedArchive(service.listLinkedArchives()[0].archiveId);
    await expect(async () => save([{ page: 1, index: 0 }])).rejects.toThrow(/only look at/);
  });
});
