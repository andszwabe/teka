import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { formatEventFrontMatter } from '../../src/core/export/exporter';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Model: Event dates (required year, optional opening/closing dates, front matter export)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-evdates-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('stores openingDate & closingDate in XMP and SQLite, survives cache wipe, and exports YAML front matter', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-with-dates');
    const cacheDir = path.join(tmpRoot, 'cache-with-dates');
    const stagingDir = path.join(tmpRoot, 'staging-with-dates');
    const dropDir = path.join(tmpRoot, 'drop-with-dates');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    fs.writeFileSync(path.join(dropDir, '01_install.jpg'), await makeJpegBuffer(240, 160));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);

      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'biennial',
          showKind: 'solo',
          year: '2026',
          openingDate: '2026-04-12',
          closingDate: '2026-06-30',
          showTitle: 'Warm Light',
          venue: 'Iolas Gallery',
          city: 'Warsaw',
          country: 'Poland',
          curator: ['Marek Nowak'],
          photographer: 'Jan Nowak',
          credit: 'Fot. Jan Nowak',
          exhibitionText: 'Curatorial essay body.',
          exhibitionTextAuthor: ['Marek Nowak'],
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [],
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');

      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const events = svc.listEvents();
      expect(events).toHaveLength(1);
      expect(events[0].year).toBe('2026');
      expect(events[0].openingDate).toBe('2026-04-12');
      expect(events[0].closingDate).toBe('2026-06-30');

      const detail = svc.listEventDetail(events[0].eventId);
      expect(detail?.event.openingDate).toBe('2026-04-12');
      expect(detail?.event.closingDate).toBe('2026-06-30');

      // Check exhibition text YAML front matter
      const textOp = plan.operations.find(
        (op) => op.action === 'write_text' && op.relativeTargetNfc.endsWith('exhibition-text.md'),
      );
      expect(textOp).toBeDefined();
      const mdContent = fs.readFileSync(textOp!.targetPath, 'utf8');
      expect(mdContent.startsWith('---\n')).toBe(true);
      expect(mdContent).toContain('year: 2026');
      expect(mdContent).toContain('opening_date: 2026-04-12');
      expect(mdContent).toContain('closing_date: 2026-06-30');
      expect(mdContent).toContain('- Opening date: 2026-04-12');
      expect(mdContent).toContain('- Closing date: 2026-06-30');
    } finally {
      svc.close();
    }

    // Wipe cache and rebuild strictly from embedded XMP keywords
    fs.rmSync(cacheDir, { recursive: true, force: true });
    const platform2 = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc2 = new ArchiveService(platform2, engine);
    try {
      await svc2.openArchive(archiveDir);
      const rebuilt = svc2.listEvents();
      expect(rebuilt).toHaveLength(1);
      expect(rebuilt[0].openingDate).toBe('2026-04-12');
      expect(rebuilt[0].closingDate).toBe('2026-06-30');
    } finally {
      svc2.close();
    }
  });

  it('leaves openingDate and closingDate null when omitted and omits them from front matter', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-year-only');
    const cacheDir = path.join(tmpRoot, 'cache-year-only');
    const stagingDir = path.join(tmpRoot, 'staging-year-only');
    const dropDir = path.join(tmpRoot, 'drop-year-only');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    fs.writeFileSync(path.join(dropDir, '01_install.jpg'), await makeJpegBuffer(200, 150));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);

      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'biennial',
          showKind: 'solo',
          year: '2025',
          showTitle: 'Minimal Dates',
          venue: 'Dwan',
          city: 'Warsaw',
          country: 'Poland',
          curator: [],
          photographer: '',
          credit: '',
          exhibitionText: 'Year only.',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [],
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');

      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const events = svc.listEvents();
      expect(events).toHaveLength(1);
      expect(events[0].year).toBe('2025');
      expect(events[0].openingDate).toBeNull();
      expect(events[0].closingDate).toBeNull();

      const fm = formatEventFrontMatter({
        title: 'Minimal Dates',
        venue: 'Dwan',
        year: '2025',
      });
      expect(fm).toContain('year: 2025');
      expect(fm).not.toContain('opening_date:');
      expect(fm).not.toContain('closing_date:');
    } finally {
      svc.close();
    }
  });
});
