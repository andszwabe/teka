/**
 * Reading the words in one chosen picture of a page whose own text can be used (F-047). The service is
 * driven without a window. A stand-in program answers in Tesseract's form; one test uses the bundled
 * Tesseract where it is installed (Linux x64).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { ocrBundleDir } from '../../src/core/documents/ocr/ocr';
import { analyzePdf } from '../../src/core/documents/pdf-layout/analyze';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import type { PdfReview } from '../../src/shared/pdf-review';
import {
  PAGE_WIDTH,
  syntheticLayoutPdf,
  type FixtureText,
} from '../helpers/synthetic-layout-pdf';
import { scanSamples, type ScanRaster } from '../helpers/synthetic-scan';

const bundle = ocrBundleDir(path.resolve(__dirname, '../../resources'));
const hasBundle = bundle !== null && fs.existsSync(path.join(bundle, 'tesseract'));

const lines = (x: number, y: number, texts: string[]): FixtureText[] =>
  texts.map((text, i) => ({ x, y: y + i * 15, text }));

const CARD = ['Paul Klee', 'Garden Wall, 1921', 'Ink on paper', '300 x 210 mm'];

/** A scanned caption card, 200 × 80 points at 300 dots per inch. */
async function scannedCard(): Promise<ScanRaster> {
  const page = await scanSamples({ texts: lines(60, 350, CARD) }, 'clean');
  const dots = page.width / PAGE_WIDTH;
  const { data, info } = await sharp(page.data, {
    raw: { width: page.width, height: page.height, channels: 1 },
  })
    .extract({
      left: Math.round(50 * dots),
      top: Math.round(330 * dots),
      width: Math.round(200 * dots),
      height: Math.round(80 * dots),
    })
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

/** Typed text with one typed caption, a work, and beside it a second work with a scanned card. */
const mixedPdf = (card: ScanRaster): Buffer =>
  syntheticLayoutPdf([
    {
      pictures: [
        { x: 60, y: 90, width: 210, height: 240 },
        { x: 60, y: 345, width: 200, height: 80, samples: card },
        { x: 330, y: 90, width: 200, height: 240 },
      ],
      texts: [
        { x: 60, y: 60, text: 'Quiet Gardens', size: 24, font: 'bold' },
        ...lines(330, 350, ['Marcel Broodthaers', 'Blue Field, 1968', 'Oil on canvas', '40 x 50 cm']),
        ...lines(60, 600, [
          'The exhibition gathers works made over many years in one quiet room.',
          'Each of them was lent by a private collection for these few weeks only.',
        ]),
      ],
    },
  ]);

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('the words in a chosen picture (F-047)', () => {
  let card: ScanRaster;
  let tmp: string;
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

  const vaultFiles = (): string[] =>
    (fs.readdirSync(curator, { recursive: true }) as string[]).sort();
  const pdfInVault = (): string => path.join(curator, '_documents', 'Mixed.pdf');
  const runLog = (): string => path.join(tmp, 'runs.log');
  const runs = (): number =>
    fs.existsSync(runLog()) ? fs.readFileSync(runLog(), 'utf8').trim().split('\n').length : 0;

  function standIn(script: string): string {
    const dir = fs.mkdtempSync(path.join(tmp, 'stand-in-'));
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.mkdirSync(path.join(dir, 'tessdata'));
    for (const name of ['liblept.so.5', 'libtesseract.so.5']) {
      fs.writeFileSync(path.join(dir, 'lib', name), '');
    }
    fs.writeFileSync(path.join(dir, 'tessdata', 'eng.traineddata'), '');
    fs.writeFileSync(path.join(dir, 'tesseract'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return dir;
  }

  /** Answers with these lines, where they stand on the card as it is drawn for reading. */
  function reading(texts: string[]): string {
    const table = texts
      .map((text, i) => [5, 1, 1, 1, i + 1, 1, 66, 60 + i * 62, 500, 46, 95, text].join('\t'))
      .join('\n');
    return standIn(`cat > /dev/null\necho run >> '${runLog()}'\ncat <<'TSV'\n${table}\nTSV`);
  }

  const itemBy = (review: PdfReview, name: string) =>
    review.items.find((i) => i.values.artists.includes(name))!;

  beforeAll(async () => {
    card = await scannedCard();
  });

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-words-'));
    const artist = path.join(tmp, 'artist');
    curator = path.join(tmp, 'curator');
    for (const dir of [artist, curator]) fs.mkdirSync(dir);
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();
    service = newService('curator-machine');
    await service.addVault({ path: curator });
    const state = await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    const file = path.join(tmp, 'Mixed.pdf');
    fs.writeFileSync(file, mixedPdf(card));
    await service.addDocuments(state.archives![0].archiveId, [file]);
    documentId = (await service.listDocuments(state.archives![0].archiveId))[0].documentId;
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== 'linux')('reads no picture until asked', async () => {
    service.ocrBundleDir = reading(CARD);
    const review = await service.getPdfReview(documentId);
    expect(runs()).toBe(0);
    expect(review.scannedPages).toEqual([]);
    expect(review.items.map((i) => i.values.title)).toEqual(['Blue Field']);
    expect(review.scan!.pictures!.map((p) => p.index)).toEqual([0, 1, 2]);
    expect(review.scan!.words).toEqual([]);
    expect(await service.readPdfScans(documentId)).toMatchObject({ read: 0 });
    expect(runs()).toBe(0);
  });

  it.skipIf(process.platform !== 'linux')(
    'offers a caption found in the chosen picture and saves only what is confirmed',
    async () => {
      service.ocrBundleDir = reading(CARD);
      const before = await service.getPdfReview(documentId);
      const files = vaultFiles();
      const source = sha(pdfInVault());

      const result = await service.readPdfPicture(documentId, 1, 1);
      expect(result).toMatchObject({ works: 1, cancelled: false });
      expect(result.words).toContain('Garden Wall, 1921');
      expect(runs()).toBe(1);
      expect(vaultFiles()).toEqual(files);

      const review = await service.getPdfReview(documentId);
      expect(review.items).toHaveLength(2);
      // What the page's own text gave stays exactly as it was.
      expect(itemBy(review, 'Marcel Broodthaers')).toEqual(before.items[0]);
      expect(review.exhibition.values.title).toBe(before.exhibition.values.title);
      const klee = itemBy(review, 'Paul Klee');
      expect(klee.values).toMatchObject({ title: 'Garden Wall', year: '1921' });
      expect(klee.fields.every((f) => f.method === 'ocr' && f.confidence === 'check')).toBe(true);
      // Paired with the work, not with the card the words were read from.
      expect(klee.pictures.map((p) => p.index)).toEqual([0]);
      expect(klee.status).toBe('new');
      expect(review.scan!.words).toMatchObject([{ page: 1, index: 1 }]);

      // Asked again, the picture is not read a second time.
      expect(await service.readPdfPicture(documentId, 1, 1)).toMatchObject({ works: 1 });
      expect(runs()).toBe(1);

      const saved = await service.savePdfReview({
        documentId,
        documentSha256: review.documentSha256,
        decisions: [
          {
            id: klee.id,
            action: 'save',
            pictures: klee.pictures.map(({ page, index }) => ({ page, index })),
            values: klee.values,
          },
        ],
        exhibition: null,
      });
      expect(saved).toMatchObject({ saved: 1, unsupported: 0 });
      expect(sha(pdfInVault())).toBe(source);
      const record = JSON.parse(
        fs.readFileSync(
          path.join(curator, '.teka', 'pdf-review', `${review.documentSha256}.json`),
          'utf8',
        ),
      );
      expect(record.items[klee.id].provenance.map((p: { method: string }) => p.method)).toContain(
        'ocr',
      );
      const again = await service.getPdfReview(documentId);
      expect(again.items.find((i) => i.id === klee.id)?.status).toBe('saved');
    },
    60_000,
  );

  it.skipIf(process.platform !== 'linux')(
    'shows words that hold no caption without making a work of them',
    async () => {
      service.ocrBundleDir = reading(['Please do not touch']);
      expect(await service.readPdfPicture(documentId, 1, 1)).toEqual({
        words: 'Please do not touch',
        works: 0,
        cancelled: false,
      });
      expect((await service.getPdfReview(documentId)).items).toHaveLength(1);
    },
  );

  it.skipIf(process.platform !== 'linux')(
    'stops when cancelled and leaves all as it was',
    async () => {
      service.ocrBundleDir = standIn(`cat > /dev/null\necho run >> '${runLog()}'\nexec sleep 30`);
      const before = await service.getPdfReview(documentId);
      const files = vaultFiles();
      const running = service.readPdfPicture(documentId, 1, 1);
      await expect(service.readPdfPicture(documentId, 1, 0)).rejects.toThrow(/already reading/);
      await expect(service.readPdfScans(documentId)).rejects.toThrow(/already reading/);
      for (let i = 0; i < 200 && runs() === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      service.cancelPdfScan(documentId);
      expect(await running).toEqual({ words: '', works: 0, cancelled: true });
      expect(vaultFiles()).toEqual(files);
      expect(await service.getPdfReview(documentId)).toEqual(before);
    },
    30_000,
  );

  it.skipIf(process.platform !== 'linux')(
    'gives up at the time limit and can be asked again',
    async () => {
      service.ocrBundleDir = standIn('exec sleep 30');
      service.ocrTimeLimitMs = 200;
      const before = await service.getPdfReview(documentId);
      await expect(service.readPdfPicture(documentId, 1, 1)).rejects.toThrow(
        /took too long.*Nothing was changed/,
      );
      expect(await service.getPdfReview(documentId)).toEqual(before);
      service.ocrTimeLimitMs = 60_000;
      service.ocrBundleDir = reading(CARD);
      expect(await service.readPdfPicture(documentId, 1, 1)).toMatchObject({ works: 1 });
    },
    30_000,
  );

  it('says so plainly when there is no OCR, and the review stays usable', async () => {
    const before = await service.getPdfReview(documentId);
    expect(before.scan!.available).toBe(false);
    const files = vaultFiles();
    await expect(service.readPdfPicture(documentId, 1, 1)).rejects.toThrow(
      /cannot read the words in pictures.*Nothing was changed/,
    );
    expect(vaultFiles()).toEqual(files);
    expect(await service.getPdfReview(documentId)).toEqual(before);
  });

  it.skipIf(process.platform !== 'linux')('refuses a picture that is not there', async () => {
    service.ocrBundleDir = reading(CARD);
    await expect(service.readPdfPicture(documentId, 1, 7)).rejects.toThrow(/not on this page/);
    await expect(service.readPdfPicture(documentId, 2, 0)).rejects.toThrow(/not on this page/);
    expect(runs()).toBe(0);
  });

  it('never reads over the words the page already has', async () => {
    const pdf = mixedPdf(card);
    const plain = await analyzePdf(pdf);
    const report = await analyzePdf(pdf, undefined, [], [
      // Where the typed caption stands.
      {
        page: 1,
        index: 2,
        lines: [{ text: 'Other Words, 1999', box: [330, 342, 440, 353], confidence: 0.9 }],
      },
    ]);
    expect(report.pages[0].blocks).toEqual(plain.pages[0].blocks);
    expect(report.works).toEqual(plain.works);
    expect(report.pairs).toEqual(plain.pairs);
    expect(report.pictureWords).toEqual([{ page: 1, index: 2, text: '' }]);
  });

  it.skipIf(!hasBundle)(
    'reads a scanned caption card with the bundled Tesseract',
    async () => {
      service.ocrBundleDir = bundle;
      const source = sha(pdfInVault());
      expect(await service.readPdfPicture(documentId, 1, 1)).toMatchObject({
        works: 1,
        cancelled: false,
      });
      const review = await service.getPdfReview(documentId);
      const klee = itemBy(review, 'Paul Klee');
      expect(klee.values).toMatchObject({ title: 'Garden Wall', year: '1921' });
      expect(klee.values.medium.toLowerCase()).toContain('ink');
      expect(klee.values.dimensions).toMatch(/300\s*[x×]\s*210\s*mm/);
      expect(klee.pictures.map((p) => p.index)).toEqual([0]);
      expect(itemBy(review, 'Marcel Broodthaers').values.title).toBe('Blue Field');
      expect(sha(pdfInVault())).toBe(source);
    },
    120_000,
  );
});
