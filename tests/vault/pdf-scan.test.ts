/**
 * Scanned pages in the PDF review (F-047), from a generated scan to a saved work. The service is
 * driven without a window. Tests with the real bundled Tesseract run on Linux x64 only.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { ocrBundleDir, OCR_UNAVAILABLE } from '../../src/core/documents/ocr/ocr';
import { analyzePdf } from '../../src/core/documents/pdf-layout/analyze';
import { runPdfPictureJob } from '../../src/core/documents/pictures';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import type { ScannedPageReading } from '../../src/shared/pdf-layout';
import type { PdfReview, PdfScanProgress } from '../../src/shared/pdf-review';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  syntheticLayoutPdf,
  type FixturePage,
  type FixtureText,
} from '../helpers/synthetic-layout-pdf';
import { scanSamples, type ScanPage, type ScanText } from '../helpers/synthetic-scan';

const bundle = ocrBundleDir(path.resolve(__dirname, '../../resources'));
// The binaries are kept out of git, so a checkout may lack them.
const hasBundle = bundle !== null && fs.existsSync(path.join(bundle, 'tesseract'));

const block = (x: number, y: number, texts: string[]): ScanText[] =>
  texts.map((text, i) => ({ x, y: y + i * 15, text }));

const SCANS: ScanPage[] = [
  {
    texts: [
      { x: 60, y: 90, text: 'Quiet Gardens', size: 30, bold: true },
      ...block(60, 130, ['Example Gallery', '12 March - 20 April 1974']),
    ],
  },
  {
    texts: [
      ...block(60, 350, ['Marcel Broodthaers', 'Blue Field, 1968', 'Oil on canvas', '40 x 50 cm']),
      ...block(330, 350, ['Paul Klee', 'Garden Wall, 1921', 'Ink on paper', '300 x 210 mm']),
    ],
    works: [
      { x: 60, y: 90, width: 210, height: 240, tone: 60 },
      { x: 330, y: 90, width: 200, height: 240, tone: 130 },
    ],
  },
];

const wholePage = (samples: Awaited<ReturnType<typeof scanSamples>>, texts?: FixtureText[]) => ({
  pictures: [{ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, samples }],
  texts,
});

async function scannedPdf(): Promise<Buffer> {
  const pages: FixturePage[] = [];
  for (const scan of SCANS) pages.push(wholePage(await scanSamples(scan, 'clean')));
  return syntheticLayoutPdf(pages);
}

/** A born-digital page with two ordinary pictures whose captions read back as private characters. */
function brokenTextPdf(): Buffer {
  const caption = (x: number, texts: string[]): FixtureText[] =>
    block(x, 350, texts).map((t) => ({ ...t, garbled: true }));
  return syntheticLayoutPdf([
    {
      pictures: [
        { x: 60, y: 90, width: 210, height: 240 },
        { x: 330, y: 90, width: 200, height: 240 },
      ],
      texts: [
        ...caption(60, ['Marcel Broodthaers', 'Blue Field, 1968', 'Oil on canvas', '40 x 50 cm']),
        ...caption(330, ['Paul Klee', 'Garden Wall, 1921', 'Ink on paper', '300 x 210 mm']),
        { x: 60, y: 700, text: 'Example Gallery' },
      ],
    },
  ]);
}

const sha = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('scanned pages in the PDF review (F-047)', () => {
  let tmp: string;
  let curator: string;
  let service: ArchiveService;
  let documentId: string;
  let archiveId: string;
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
  const pdfInVault = (): string => path.join(curator, '_documents', 'Scan.pdf');

  /** A stand-in for the bundled program, for what the real one cannot be made to do. */
  function standIn(script: string): string {
    const dir = path.join(tmp, 'stand-in');
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tessdata'), { recursive: true });
    for (const name of ['liblept.so.5', 'libtesseract.so.5']) {
      fs.writeFileSync(path.join(dir, 'lib', name), '');
    }
    fs.writeFileSync(path.join(dir, 'tessdata', 'eng.traineddata'), '');
    fs.writeFileSync(path.join(dir, 'tesseract'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return dir;
  }

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-scan-'));
    const artist = path.join(tmp, 'artist');
    curator = path.join(tmp, 'curator');
    for (const dir of [artist, curator]) fs.mkdirSync(dir);
    const theirs = newService('artist-machine');
    await theirs.openArchive(artist);
    await theirs.close();
    service = newService('curator-machine');
    await service.addVault({ path: curator });
    const state = await service.linkArtistVault({ path: artist, name: 'Example Archive' });
    const file = path.join(tmp, 'Scan.pdf');
    fs.writeFileSync(file, await scannedPdf());
    archiveId = state.archives![0].archiveId;
    await service.addDocuments(archiveId, [file]);
    documentId = (await service.listDocuments(archiveId))[0].documentId;
  });

  afterEach(async () => {
    for (const s of services.splice(0)) await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('says so plainly and changes nothing when there is no OCR', async () => {
    const before = vaultFiles();
    const review = await service.getPdfReview(documentId);
    expect(review.scannedPages).toEqual([1, 2]);
    expect(review.scan).toMatchObject({ available: false, waiting: [1, 2] });
    await expect(service.readPdfScans(documentId)).rejects.toThrow(OCR_UNAVAILABLE);
    expect(vaultFiles()).toEqual(before);
  });

  it.skipIf(process.platform !== 'linux')('stops when cancelled and leaves all as it was', async () => {
    service.ocrBundleDir = standIn('exec sleep 30');
    const before = vaultFiles();
    const running = service.readPdfScans(documentId, ({ done }) => {
      if (done === 0) setTimeout(() => service.cancelPdfScan(documentId), 1500);
    });
    await expect(service.readPdfScans(documentId)).rejects.toThrow(/already reading/);
    expect(await running).toEqual({ read: 0, failed: 0, cancelled: true });
    expect(vaultFiles()).toEqual(before);
    expect((await service.getPdfReview(documentId)).scan?.waiting).toEqual([1, 2]);
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('refuses to go on without a working program', async () => {
    service.ocrBundleDir = standIn('exit 1');
    await expect(service.readPdfScans(documentId)).rejects.toThrow(OCR_UNAVAILABLE);
    // The reading can be started again afterwards.
    await expect(service.readPdfScans(documentId)).rejects.toThrow(OCR_UNAVAILABLE);
  }, 30_000);

  describe.skipIf(!hasBundle)('with the bundled Tesseract', () => {
    const itemBy = (review: PdfReview, name: string) =>
      review.items.find((i) => i.values.artists.includes(name))!;

    it('suggests works from a scan and saves what is confirmed', async () => {
      service.ocrBundleDir = bundle;
      const source = sha(pdfInVault());
      const progress: PdfScanProgress[] = [];
      const started = performance.now();
      const result = await service.readPdfScans(documentId, (p) => progress.push(p));
      console.info(`two scanned pages read in ${((performance.now() - started) / 1000).toFixed(2)} s`);
      expect(result).toEqual({ read: 2, failed: 0, cancelled: false });
      expect(progress.map((p) => p.done)).toEqual([0, 1, 2]);

      const review = await service.getPdfReview(documentId);
      expect(review.scan).toMatchObject({ waiting: [], read: [1, 2] });
      expect(review.scannedPages).toEqual([]);
      expect(review.scan!.regions).toHaveLength(2);
      const klee = itemBy(review, 'Paul Klee');
      expect(klee.values).toMatchObject({ title: 'Garden Wall', year: '1921' });
      expect(klee.values.medium.toLowerCase()).toContain('ink');
      expect(klee.values.dimensions).toMatch(/300\s*[x×]\s*210\s*mm/);
      expect(review.exhibition.values).toMatchObject({
        startDate: '1974-03-12',
        endDate: '1974-04-20',
      });
      expect(klee.fields.every((f) => f.method === 'ocr' && f.confidence === 'check')).toBe(true);
      const blue = itemBy(review, 'Marcel Broodthaers');
      expect(blue.values).toMatchObject({ title: 'Blue Field', year: '1968' });
      for (const item of [klee, blue]) {
        expect(item.pictures).toHaveLength(1);
        expect(item.pictures[0].region).toBeDefined();
        expect(item.status).toBe('new');
      }
      expect(review.exhibition.values.title).toBe('Quiet Gardens');
      // Reading alone saves nothing.
      expect(vaultFiles().filter((f) => f.endsWith('.png') || f.endsWith('.jpg'))).toEqual([]);

      const saved = await service.savePdfReview({
        documentId,
        documentSha256: review.documentSha256,
        decisions: [
          {
            id: klee.id,
            action: 'save',
            pictures: klee.pictures.map(({ page, index, region }) => ({ page, index, region })),
            values: klee.values,
          },
        ],
        exhibition: null,
      });
      expect(saved).toMatchObject({ saved: 1, unsupported: 0 });
      expect(sha(pdfInVault())).toBe(source);

      const master = vaultFiles().find((f) => f.endsWith('.png') && !f.startsWith('.teka'))!;
      const size = await sharp(path.join(curator, master)).metadata();
      // The work is 200 × 240 points on a page scanned at 300 dots per inch.
      expect(Math.abs(size.width! - (200 * 300) / 72)).toBeLessThan(30);
      expect(Math.abs(size.height! - (240 * 300) / 72)).toBeLessThan(30);

      const record = JSON.parse(
        fs.readFileSync(
          path.join(curator, '.teka', 'pdf-review', `${review.documentSha256}.json`),
          'utf8',
        ),
      );
      expect(record.items[klee.id].pictures[0].method).toBe('cv');
      expect(record.items[klee.id].provenance.map((p: { method: string }) => p.method)).toContain(
        'ocr',
      );

      // Opened again, nothing is read twice and the saved work is marked.
      expect(await service.readPdfScans(documentId)).toMatchObject({ read: 0 });
      const again = await service.getPdfReview(documentId);
      expect(again.items.find((i) => i.id === klee.id)?.status).toBe('saved');
    }, 300_000);

    it('reads a page whose text is broken from how it looks', async () => {
      service.ocrBundleDir = bundle;
      const file = path.join(tmp, 'Broken.pdf');
      fs.writeFileSync(file, brokenTextPdf());
      await service.addDocuments(archiveId, [file]);
      const added = (await service.listDocuments(archiveId)).find(
        (d) => d.documentId !== documentId,
      )!;

      const before = await service.getPdfReview(added.documentId);
      expect(before.scan).toMatchObject({ waiting: [1], read: [] });
      expect(before.items).toEqual([]);

      expect(await service.readPdfScans(added.documentId)).toMatchObject({ read: 1, failed: 0 });
      const review = await service.getPdfReview(added.documentId);
      const blue = itemBy(review, 'Marcel Broodthaers');
      expect(blue.values).toMatchObject({ title: 'Blue Field', year: '1968' });
      expect(blue.values.medium.toLowerCase()).toBe('oil on canvas');
      expect(blue.values.dimensions).toMatch(/40\s*[x×]\s*50\s*cm/);
      const klee = itemBy(review, 'Paul Klee');
      expect(klee.values).toMatchObject({ title: 'Garden Wall', year: '1921' });
      for (const item of [blue, klee]) {
        expect(item.fields.every((f) => f.method === 'ocr' && f.confidence === 'check')).toBe(true);
        // The file's own pictures stay: nothing is cut out of a page that is not a scan.
        expect(item.pictures).toHaveLength(1);
        expect(item.pictures[0].region).toBeUndefined();
      }
    }, 300_000);
  });
});

describe('what reading a scan may change (F-047)', () => {
  const picture = { width: 40, height: 56, data: Buffer.alloc(40 * 56, 200) };
  const reading: ScannedPageReading = {
    page: 1,
    regions: [],
    lines: [{ text: 'Read From The Picture', box: [60, 400, 300, 412], confidence: 0.9 }],
  };
  const words = (report: Awaited<ReturnType<typeof analyzePdf>>): string =>
    report.pages[0].blocks.map((b) => b.text).join(' ');

  it('never replaces the file’s own text', async () => {
    const own = 'Marcel Broodthaers, Blue Field, 1968, oil on canvas';
    const pdf = syntheticLayoutPdf([wholePage(picture, [{ x: 60, y: 200, text: own }])]);
    const report = await analyzePdf(pdf, undefined, [reading]);
    expect(report.scanPages).toEqual([]);
    expect(words(report)).toBe(own);
  });

  it('fills a page whose text is garbled', async () => {
    const garbled = '\uE001\uE002\uE003\uE004\uE005\uE006'.repeat(6);
    const pdf = syntheticLayoutPdf([wholePage(picture, [{ x: 60, y: 200, text: garbled }])]);
    const report = await analyzePdf(pdf, undefined, [reading]);
    expect(report.scanPages).toEqual([1]);
    expect(words(report)).toBe('Read From The Picture');
  });

  it('reads a broken page with no full-page picture, and leaves its good words alone', async () => {
    const pdf = brokenTextPdf();
    const unread = await analyzePdf(pdf);
    expect(unread.scanPages).toEqual([1]);

    const report = await analyzePdf(pdf, undefined, [reading]);
    expect(words(report)).toContain('Read From The Picture');
    expect(words(report)).toContain('Example Gallery');
    expect(words(report)).not.toMatch(/\p{Co}/u);
    // The broken text is kept as the file holds it.
    const kept = report.pages[0].unusableRuns!;
    expect(kept).toHaveLength(8);
    expect(kept.every((run) => /^\p{Co}+$/u.test(run.text.replace(/\s/g, '')))).toBe(true);
    expect(report.pages[0].pictures).toEqual(unread.pages[0].pictures);
  });

  it('draws the lettering of such a page, and only that', async () => {
    const drawn = await runPdfPictureJob({ kind: 'scan', data: brokenTextPdf(), page: 1 });
    if (drawn.kind !== 'scan') throw new Error('no page');
    expect(drawn.regions).toEqual([]);
    const darkest = async (top: number, height: number): Promise<number> => {
      const part = await sharp(drawn.png)
        .extract({
          left: 0,
          top: Math.round(top * drawn.scale),
          width: Math.round(PAGE_WIDTH * drawn.scale),
          height: Math.round(height * drawn.scale),
        })
        .toBuffer();
      return (await sharp(part).stats()).channels[0].min;
    };
    expect(await darkest(335, 70)).toBeLessThan(50);
    // The pictures are left out, so nothing in them can be read as the page's words.
    expect(await darkest(90, 240)).toBe(255);
  });

  it('keeps a page number of the file beside what was read', async () => {
    const pdf = syntheticLayoutPdf([wholePage(picture, [{ x: 280, y: 600, text: '12' }])]);
    const report = await analyzePdf(pdf, undefined, [reading]);
    expect(words(report)).toContain('Read From The Picture');
    expect(words(report)).toContain('12');
  });
});
