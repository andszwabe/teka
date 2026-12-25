import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ArtworkObjectEntry, IngestRequest } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

function listAllRelativeFiles(dir: string): string[] {
  const out: string[] = [];
  function walk(curr: string): void {
    if (!fs.existsSync(curr)) return;
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(dir, full).replace(/\\/g, '/'));
    }
  }
  walk(dir);
  return out.sort();
}

describe('Cross-layer coherence: ingest -> scanner -> rename -> Day-2 Share JPEG -> counts', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-coherence-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('1. Ingests an artwork into _web + _master, leaves the camera original and its sidecars untouched, and renames the archived files atomically', async () => {
    const incomingDir = path.join(tmpRoot, 'in-1');
    const archiveDir = path.join(tmpRoot, 'arc-1');
    const cacheDir = path.join(tmpRoot, 'cache-1');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    // Same plate at two sizes: the small JPEG sits in the web pixel family and content-verifies
    // against the TIFF master, so the pairing ladder yields a real master + web pair.
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001.tif'), await makePlateTiffBuffer(200, 150, 9));
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001.jpg'), await makePlateJpegBuffer(100, 75, 9));
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001.cr3'), await makeSyntheticCr3Buffer(200, 150));
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001.xmp'), '<xmp/>');
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001.CR3.xmp'), '<dt/>');
    fs.writeFileSync(path.join(incomingDir, 'IMG_1001_01.CR3.xmp'), '<dt-dup/>');

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    // The `.CR3.xmp` sidecars keep their extension in the stem and form their own cards.
    expect(cards).toHaveLength(3);
    expect(cards[0].files).toHaveLength(4);

    const work: ArtworkObjectEntry = {
      invNo: generateArtworkInvNo('2026'),
      title: 'Nowy Obraz',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'oil on canvas',
      heightCm: 40,
      widthCm: 30,
      depthCm: null,
      dimensionsRaw: '40 × 30 cm',
      copyright: '© Katarzyna Kobro',
    };

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        studio: {
          year: '2026',
          photographer: 'Katarzyna Kobro',
          credit: '',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'oil on canvas',
          defaultCopyright: '© Katarzyna Kobro',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: work,
            shotVariant: 'crop',
          },
        ],
      },
      cards,
    );

    expect(plan.validation.valid).toBe(true);
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });

    // Two files: the master in its child folder and the web image flat beside it. The camera original and its two
    // sidecars never enter the archive (D-94) — they are still where the camera left them, under their camera names.
    // Sorted, as a file browser would: `_master/` sorts before the flat `_web` file.
    // The low-level ingest path does not mint the vault identity (D-113 mints it at first OPEN), so the
    // archive holds exactly the artwork files here — the vault control area appears at openArchive below.
    expect(listAllRelativeFiles(archiveDir)).toEqual([
      '2026/nowy-obraz_40x30cm/nowy-obraz_40x30cm_master/nowy-obraz_40x30cm_master_crop.tif',
      '2026/nowy-obraz_40x30cm/nowy-obraz_40x30cm_web_crop.jpg',
    ]);
    // What is left in the delivery folder: the camera original, all three sidecars — and the two files that were
    // copied into the archive, because ingest copies rather than moves.
    expect(fs.readdirSync(incomingDir).sort()).toEqual([
      'IMG_1001.CR3.xmp',
      'IMG_1001.cr3',
      'IMG_1001.jpg',
      'IMG_1001.tif',
      'IMG_1001.xmp',
      'IMG_1001_01.CR3.xmp',
    ]);

    const jpgTags = await engine.readRawTags(
      path.join(archiveDir, '2026/nowy-obraz_40x30cm/nowy-obraz_40x30cm_web_crop.jpg'),
    );
    expect(jpgTags['XMP-xmpMM:PreservedFileName']).toBe('IMG_1001.jpg');

    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      expect(summary.totalFiles).toBe(2);
      expect(summary.totalStacks).toBe(1);

      const stacks = svc.listStacks({});
      expect(stacks).toHaveLength(1);
      expect(stacks[0].assetRole).toBe('work_stack');
      expect(stacks[0].files).toHaveLength(2);

      await svc.renameShotImages(stacks[0].shotKey, 'zmieniony-tytul_40x30cm_crop');
      expect(listAllRelativeFiles(archiveDir)).toEqual([
        '.teka/vault.json',
        '2026/nowy-obraz_40x30cm/nowy-obraz_40x30cm_master/zmieniony-tytul_40x30cm_master_crop.tif',
        '2026/nowy-obraz_40x30cm/zmieniony-tytul_40x30cm_web_crop.jpg',
      ]);

      const afterRenameStacks = svc.listStacks({});
      expect(afterRenameStacks).toHaveLength(1);
      expect(afterRenameStacks[0].files).toHaveLength(2);
    } finally {
      await svc.close();
    }
  });

  it('2. Auto-generates _web.jpg (not _master_web.jpg) for master-only event view and scans it into 1 exhibition_view stack', async () => {
    const incomingDir = path.join(tmpRoot, 'in-2');
    const archiveDir = path.join(tmpRoot, 'arc-2');
    const cacheDir = path.join(tmpRoot, 'cache-2');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(incomingDir, 'VIEW_01.tif'), await make16BitTiffBuffer(240, 180));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards).toHaveLength(1);

    const req: IngestRequest = {
      branch: 'exhibition',
      inputFolder: incomingDir,
      targetArchiveRoot: archiveDir,
      exhibition: {
        showKind: 'solo',
        year: '2026',
        showTitle: 'Soft Horizon',
        venue: 'Repassage',
        city: 'Warsaw',
        country: 'Poland',
        curator: '',
        photographer: 'Jan Kowalski',
        credit: '',
      },
      items: [
        {
          cardId: cards[0].cardId,
          classification: 'view',
          viewKind: 'install',
          visibleArtworks: [],
        },
      ],
    };

    const plan = await planIngest(req, cards);
    expect(plan.validation.valid).toBe(true);
    expect(plan.missingJpegTargets).toHaveLength(1);

    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });

    const files = listAllRelativeFiles(archiveDir);
    expect(files).toEqual([
      '2026/26_repassage_soft-horizon/26_soft-horizon_install_01_master.tif',
      '2026/26_repassage_soft-horizon/26_soft-horizon_install_01_web.jpg',
    ]);
    expect(files.some((f) => f.includes('_master_web'))).toBe(false);

    const shareTags = await engine.readRawTags(
      path.join(archiveDir, '2026/26_repassage_soft-horizon/26_soft-horizon_install_01_web.jpg'),
    );
    expect(shareTags['XMP-xmpMM:PreservedFileName']).toBe('VIEW_01.tif');

    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      expect(summary.totalFiles).toBe(2);
      expect(summary.totalStacks).toBe(1);
      expect(summary.missingJpegCount).toBe(0);
      const stacks = svc.listStacks({});
      expect(stacks[0].assetRole).toBe('exhibition_view');
      expect(stacks[0].hasMaster).toBe(true);
      expect(stacks[0].hasJpeg).toBe(true);
    } finally {
      await svc.close();
    }
  });

  it('3. Day-2 generateMissingJpeg writes _web JPEG flat in artwork folder (outside _master/) with xmpMM:PreservedFileName', async () => {
    const incomingDir = path.join(tmpRoot, 'in-3');
    const archiveDir = path.join(tmpRoot, 'arc-3');
    const cacheDir = path.join(tmpRoot, 'cache-3');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    // Place master TIFF directly inside <work>_master/ with no _web.jpg yet
    const workDir = path.join(archiveDir, '2026', 'ciche-swiatlo_50x60cm');
    const uexpDir = path.join(workDir, 'ciche-swiatlo_50x60cm_master');
    fs.mkdirSync(uexpDir, { recursive: true });
    fs.writeFileSync(
      path.join(uexpDir, 'ciche-swiatlo_50x60cm_master_crop.tif'),
      await make16BitTiffBuffer(240, 180),
    );

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      const summaryBefore = await svc.openArchive(archiveDir);
      expect(summaryBefore.missingJpegCount).toBe(1);
      const stack = svc.listStacks({})[0];

      const res = await svc.generateMissingJpeg(stack.shotKey, 'srgb');
      expect(path.basename(res.outputPath)).toBe('ciche-swiatlo_50x60cm_web_crop.jpg');
      expect(path.dirname(res.outputPath)).toBe(workDir);
      expect(res.outputPath.includes('px.jpg')).toBe(false);

      const tags = await engine.readRawTags(res.outputPath);
      expect(tags['XMP-xmpMM:PreservedFileName']).toBe('ciche-swiatlo_50x60cm_web_crop.jpg');

      const stacksAfter = svc.listStacks({});
      expect(stacksAfter).toHaveLength(1);
      expect(stacksAfter[0].hasJpeg).toBe(true);
      expect(stacksAfter[0].files).toHaveLength(2);
    } finally {
      await svc.close();
    }
  });

  it('4. eventShotCount counts only exhibition_view stacks visibly containing the work and excludes views themselves', async () => {
    const incomingDir = path.join(tmpRoot, 'in-4');
    const archiveDir = path.join(tmpRoot, 'arc-4');
    const cacheDir = path.join(tmpRoot, 'cache-4');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(incomingDir, 'SHOT_WORK.jpg'), await makeJpegBuffer(240, 180));
    fs.writeFileSync(path.join(incomingDir, 'SHOT_VIEW_1.jpg'), await makeJpegBuffer(240, 180));
    fs.writeFileSync(path.join(incomingDir, 'SHOT_VIEW_2.jpg'), await makeJpegBuffer(240, 180));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    const work: ArtworkObjectEntry = {
      invNo: generateArtworkInvNo('2026'),
      title: 'Błękitny Horyzont',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'oil on canvas',
      heightCm: 100,
      widthCm: 120,
      depthCm: null,
      dimensionsRaw: '100 × 120 cm',
      copyright: null,
    };

    const plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          showKind: 'duo',
          year: '2026',
          showTitle: 'Dwa Brzegi',
          venue: 'Galeria Repassage',
          city: 'Warsaw',
          country: 'Poland',
          curator: '',
          photographer: 'Jan Kowalski',
          credit: '',
        },
        items: [
          {
            cardId: cards.find((c) => c.baseName === 'SHOT_WORK')!.cardId,
            classification: 'artwork',
            artwork: work,
            shotVariant: 'crop',
          },
          {
            cardId: cards.find((c) => c.baseName === 'SHOT_VIEW_1')!.cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [work],
          },
          {
            cardId: cards.find((c) => c.baseName === 'SHOT_VIEW_2')!.cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [],
          },
        ],
      },
      cards,
    );

    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const stacks = svc.listStacks({});
      const workStack = stacks.find((s) => s.assetRole === 'work_stack')!;
      const viewStacks = stacks.filter((s) => s.assetRole === 'exhibition_view');
      expect(viewStacks).toHaveLength(2);

      // Exactly 1 view visibly contains the work; the artwork stack itself (even with venue & showKind) must NOT self-count!
      const detail = svc.listArtworkDetail(work.invNo)!;
      expect(detail.eventImages).toHaveLength(1);
      expect(workStack.eventShotCount).toBe(1);
      expect(viewStacks.every((v) => v.eventShotCount === undefined)).toBe(true);
    } finally {
      await svc.close();
    }
  });
});
