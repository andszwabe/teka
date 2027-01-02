import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { dimensionValues, parseDateRange } from '../../src/core/documents/pdf-review';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { collectCatalogueInput } from '../../src/electron/portfolio/catalogue-input';
import type { PdfReview, SavePdfReviewInput } from '../../src/shared/pdf-review';
import type { UserRole } from '../../src/shared/types';
import { syntheticLayoutPdf, type FixtureText } from '../helpers/synthetic-layout-pdf';

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const samples = (width: number, height: number, step: number) => {
  const data = Buffer.alloc(width * height);
  for (let i = 0; i < data.length; i += 1) data[i] = (i * step) % 251;
  return { width, height, data };
};
const SMALL = samples(60, 40, 3);
const LARGE = samples(1600, 40, 7);

const lines = (x: number, y: number, texts: string[], size = 9): FixtureText[] =>
  texts.map((text, i) => ({
    x,
    y: y + i * size * 1.3,
    text,
    size,
    ...(i === 1 ? { font: 'italic' as const } : {}),
  }));

const PDF = syntheticLayoutPdf([
  {
    texts: [
      { x: 50, y: 200, text: 'Quiet Gardens', size: 32, font: 'bold' },
      { x: 50, y: 250, text: 'Example Gallery', size: 12 },
      { x: 50, y: 266, text: '12 March – 20 April 1974', size: 12 },
    ],
  },
  {
    texts: [
      ...lines(50, 265, ['Marcel Broodthaers', 'Blue Field, 1968', 'Oil on canvas', '40 × 50 cm']),
      ...lines(320, 265, ['Paul Klee', 'Garden Wall, 1921', 'Ink on paper', '300 × 210 mm']),
    ],
    pictures: [
      { x: 50, y: 100, width: 200, height: 150, samples: SMALL },
      { x: 320, y: 100, width: 200, height: 150, samples: LARGE },
    ],
  },
]);

describe('reviewing and saving what TEKA reads in a PDF (F-046)', () => {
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

  const everything = (root: string): string[] =>
    (fs.readdirSync(root, { recursive: true }) as string[]).sort();
  const masters = (): string[] =>
    everything(curator).filter((f) => f.endsWith('.png') && !f.startsWith('.teka'));
  const pdfInVault = (): string => path.join(curator, '_documents', 'Catalogue.pdf');

  const asRole = (role: UserRole): void => {
    service.saveUserProfile({ displayName: 'Example Person', role });
  };

  const workBy = (review: PdfReview, name: string) =>
    review.items.find((i) => i.values.artists.includes(name))!;

  /** The form as it starts, accepted. */
  const accept = (
    review: PdfReview,
    names: string[],
    change: Partial<SavePdfReviewInput> = {},
  ): SavePdfReviewInput => ({
    documentId: review.documentId,
    documentSha256: review.documentSha256,
    decisions: names.map((name) => {
      const item = workBy(review, name);
      return {
        id: item.id,
        action: 'save' as const,
        pictures: item.pictures.map(({ page, index }) => ({ page, index })),
        values: item.values,
      };
    }),
    exhibition: null,
    ...change,
  });

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-review-'));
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

  it('reads caption and picture pairs with their source, and writes nothing', async () => {
    const before = everything(curator);
    const review = await service.getPdfReview(documentId);

    const klee = workBy(review, 'Paul Klee');
    expect(klee).toMatchObject({
      page: 2,
      status: 'new',
      artistFrom: 'caption',
      match: 'position',
      pictures: [{ page: 2, index: 1, width: 1600, height: 40 }],
      values: {
        artists: ['Paul Klee'],
        title: 'Garden Wall',
        year: '1921',
        medium: 'Ink on paper',
        dimensions: '300 × 210 mm',
      },
    });
    expect(klee.fields.find((f) => f.field === 'title')).toMatchObject({
      page: 2,
      sourceText: 'Garden Wall, 1921',
    });
    expect(review.exhibition.values).toMatchObject({
      title: 'Quiet Gardens',
      venue: 'Example Gallery',
      startDate: '1974-03-12',
      endDate: '1974-04-20',
    });
    expect(everything(curator)).toEqual(before);
    expect(service.listArtworks()).toEqual([]);
  });

  it.each<[UserRole, boolean]>([
    ['artist', false],
    ['curator', true],
    ['gallerist', true],
  ])('starts the form for the %s profile', async (role, record) => {
    asRole(role);
    const review = await service.getPdfReview(documentId);
    expect(review.role).toBe(role);
    expect(review.exhibition.suggested).toBe(record);
    expect(review.defaultArtist).toBe('Example Archive');
    // A name in the PDF wins in every profile.
    expect(review.items.map((i) => i.values.artists)).toEqual([
      ['Marcel Broodthaers'],
      ['Paul Klee'],
    ]);
  });

  it.each<UserRole>(['artist', 'curator', 'gallerist'])(
    'saves only what a %s confirmed, and leaves the PDF as it was',
    async (role) => {
      asRole(role);
      const review = await service.getPdfReview(documentId);
      const pdf = sha(pdfInVault());
      const artistBefore = everything(artist);

      expect(await service.savePdfReview(accept(review, ['Marcel Broodthaers']))).toMatchObject({
        saved: 1,
        exhibition: null,
      });

      expect(service.listArtworks()).toMatchObject([
        { title: 'Blue Field', year: '1968', creator: 'Marcel Broodthaers' },
      ]);
      expect(service.listExhibitions().exhibitions).toEqual([]);
      const master = await sharp(path.join(curator, masters()[0]))
        .toColourspace('b-w')
        .raw()
        .toBuffer();
      expect(master.equals(SMALL.data)).toBe(true);
      expect(sha(pdfInVault())).toBe(pdf);
      expect(everything(artist)).toEqual(artistBefore);
      // Pictures from a PDF never become the owner's own portfolio.
      expect((await collectCatalogueInput(service, curator)).artworks).toEqual([]);
    },
  );

  it('keeps edits, several artists and left-out fields, with where each came from', async () => {
    const review = await service.getPdfReview(documentId);
    const input = accept(review, ['Paul Klee']);
    input.decisions[0].values = {
      artists: ['Paul Klee', 'Marcel Broodthaers', ' Paul Klee '],
      title: 'Wall',
      year: '1921',
      medium: '',
      dimensions: '300 × 210 mm',
    };
    await service.savePdfReview(input);

    const [work] = service.listArtworks();
    expect(work).toMatchObject({
      title: 'Wall',
      creators: ['Paul Klee', 'Marcel Broodthaers'],
    });
    expect(work.medium ?? '').toBe('');
    const meta = service.listStacks({})[0].metadata!.artworks[0];
    expect([meta.heightCm, meta.widthCm]).toEqual([30, 21]);

    const dir = path.join(curator, '.teka', 'pdf-review');
    const stored = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
    const provenance = stored.items[input.decisions[0].id].provenance;
    expect(
      Object.fromEntries(
        provenance.map((p: { field: string; decision: string }) => [p.field, p.decision]),
      ),
    ).toEqual({
      artist: 'accepted',
      title: 'edited',
      year: 'accepted',
      medium: 'ignored',
      dimensions: 'accepted',
    });
  });

  it('remembers what was saved and ignored, also after the PDF is added again', async () => {
    const review = await service.getPdfReview(documentId);
    const klee = workBy(review, 'Paul Klee');
    const input = accept(review, ['Marcel Broodthaers']);
    input.decisions.push({ ...accept(review, ['Paul Klee']).decisions[0], action: 'ignore' });
    expect(await service.savePdfReview(input)).toMatchObject({ saved: 1, ignored: 1 });
    const files = masters();

    await service.close();
    service = newService('curator-machine');
    await service.openArchive(curator);
    const archive = service.listLinkedArchives()[0].archiveId;
    expect(await service.addDocuments(archive, [path.join(tmp, 'Catalogue.pdf')])).toMatchObject({
      duplicates: 1,
    });
    const again = await service.getPdfReview(documentId);
    expect(again.items.map((i) => i.status)).toEqual(['saved', 'ignored']);

    expect(await service.savePdfReview(accept(again, ['Marcel Broodthaers']))).toMatchObject({
      saved: 0,
      alreadySaved: 1,
    });
    expect(masters()).toEqual(files);

    // Ignoring can be taken back.
    await service.savePdfReview({
      ...accept(again, []),
      decisions: [
        { id: klee.id, action: 'undecided', pictures: [], values: klee.values },
      ],
    });
    expect((await service.getPdfReview(documentId)).items.map((i) => i.status)).toEqual([
      'saved',
      'new',
    ]);
  });

  it('finds a picture picked by hand before, and the manual picker still works after', async () => {
    const pick = { page: 2, index: 0 };
    await service.savePagePictures({ documentId, artistName: 'Marcel Broodthaers', picks: [pick] });
    const review = await service.getPdfReview(documentId);
    expect(await service.savePdfReview(accept(review, ['Marcel Broodthaers']))).toMatchObject({
      saved: 0,
      alreadySaved: 1,
    });
    await service.savePdfReview(accept(review, ['Paul Klee']));
    expect(
      await service.savePagePictures({
        documentId,
        artistName: 'Paul Klee',
        picks: [{ page: 2, index: 1 }],
      }),
    ).toMatchObject({ saved: 0, alreadySaved: 1 });
    expect(service.listArtworks()).toHaveLength(2);
  });

  it('saves a work added by hand with two pictures, and finds each again', async () => {
    const review = await service.getPdfReview(documentId);
    const picks = [
      { page: 2, index: 0 },
      { page: 2, index: 1 },
    ];
    const values = {
      artists: ['Example Archive'],
      title: 'Pair',
      year: '',
      medium: '',
      dimensions: '',
    };
    const input = {
      ...accept(review, []),
      decisions: [{ id: 'manual-one', action: 'save' as const, pictures: picks, values }],
    };
    expect(await service.savePdfReview(input)).toMatchObject({ saved: 1 });
    expect(service.listArtworks()).toHaveLength(1);
    expect(masters()).toHaveLength(2);
    for (const pick of picks) {
      expect(
        await service.savePagePictures({
          documentId,
          artistName: 'Example Archive',
          picks: [pick],
        }),
      ).toMatchObject({ saved: 0, alreadySaved: 1 });
    }
    const again = await service.getPdfReview(documentId);
    expect(again.items.find((i) => i.id === 'manual-one')).toMatchObject({
      status: 'saved',
      pictures: [{ index: 0 }, { index: 1 }],
    });
  });

  it('records the exhibition once, and adds works accepted later to it', async () => {
    const review = await service.getPdfReview(documentId);
    const exhibition = review.exhibition.values;
    expect(
      await service.savePdfReview(accept(review, ['Marcel Broodthaers'], { exhibition })),
    ).toMatchObject({ saved: 1, exhibition: 'created' });
    expect(
      await service.savePdfReview(accept(review, ['Paul Klee'], { exhibition })),
    ).toMatchObject({ saved: 1, exhibition: 'updated' });
    expect(await service.savePdfReview(accept(review, [], { exhibition }))).toMatchObject({
      exhibition: 'unchanged',
    });

    const { exhibitions } = service.listExhibitions();
    expect(exhibitions).toHaveLength(1);
    expect(exhibitions[0].record).toMatchObject({
      title: 'Quiet Gardens',
      venue: 'Example Gallery',
      startDate: '1974-03-12',
      endDate: '1974-04-20',
      status: 'past',
    });
    expect(exhibitions[0].record.attachments.map((a) => a.kind).sort()).toEqual([
      'pdfPage',
      'work',
      'work',
    ]);
    expect(exhibitions[0].attachmentStates.every((s) => s.found)).toBe(true);
  });

  it('never joins a suggestion to a work of the same title and year', async () => {
    const first = await service.getPdfReview(documentId);
    await service.savePdfReview(accept(first, ['Marcel Broodthaers']));
    const input = accept(first, ['Paul Klee']);
    input.decisions[0].values = { ...input.decisions[0].values, title: 'Blue Field', year: '1968' };
    await expect(service.savePdfReview(input)).rejects.toThrow(/title and year/);
    expect(service.listArtworks()).toHaveLength(1);
    expect(masters()).toHaveLength(1);
  });

  it('refuses incomplete or outdated choices before anything is written', async () => {
    const review = await service.getPdfReview(documentId);
    const before = everything(curator);
    const good = accept(review, ['Paul Klee']);
    const [decision] = good.decisions;
    const bad: [Partial<SavePdfReviewInput>, RegExp][] = [
      [{ decisions: [{ ...decision, pictures: [] }] }, /Choose a picture/],
      [{ decisions: [{ ...decision, values: { ...decision.values, artists: [] } }] }, /artist/],
      [{ decisions: [{ ...decision, values: { ...decision.values, year: '1920–21' } }] }, /year/],
      [
        { decisions: [{ ...decision, values: { ...decision.values, dimensions: '40 × 50' } }] },
        /unit/,
      ],
      [{ decisions: [decision, { ...decision, id: 'manual-two' }] }, /two works/],
      [{ exhibition: { ...review.exhibition.values, startDate: '1974-02-30' } }, /dates/],
      [{ documentSha256: 'another' }, /has changed/],
      [{ decisions: [] }, /Choose what/],
    ];
    for (const [change, why] of bad) {
      await expect(service.savePdfReview({ ...good, ...change })).rejects.toThrow(why);
    }
    expect(everything(curator)).toEqual(before);
  });

  it('is not offered while an artist archive is shown', async () => {
    const review = await service.getPdfReview(documentId);
    await service.openLinkedArchive(service.listLinkedArchives()[0].archiveId);
    await expect(service.getPdfReview(documentId)).rejects.toThrow(/only look at/);
    await expect(async () =>
      service.savePdfReview(accept(review, ['Paul Klee'])),
    ).rejects.toThrow(/only look at/);
  });

  it('reads dates and measurements only when they are clear', () => {
    expect(parseDateRange('3–20 May 2019')).toEqual({
      startDate: '2019-05-03',
      endDate: '2019-05-20',
    });
    expect(parseDateRange('12 grudnia – 3 stycznia 2020')).toEqual({
      startDate: '2019-12-12',
      endDate: '2020-01-03',
    });
    expect(parseDateRange('Spring 2019')).toEqual({ startDate: '', endDate: '' });
    expect(dimensionValues('10 × 20 in')).toMatchObject({ heightCm: 25.4, widthCm: 50.8 });
    expect(dimensionValues('300 × 210 mm')).toMatchObject({ dimensionsRaw: '30 × 21 cm' });
    expect(dimensionValues('10 × 20')).toMatchObject({ heightCm: null, dimensionsRaw: null });
  });
});
