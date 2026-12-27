import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo, parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Phase 1 Task 1: event_kind, show_kind, country metadata, CSV and filters', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p1-t1-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('ingests with event kind Museum + duo + country, reads back off written files, filters by event kind, and exports CSV columns', async () => {
    const incomingDir = path.join(tmpRoot, 'incoming-museum');
    const archiveDir = path.join(tmpRoot, 'archive-museum');
    const cacheDir = path.join(tmpRoot, 'cache-museum');
    const stagingDir = path.join(tmpRoot, 'staging-museum');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(incomingDir, 'IMG_001.jpg'), await makeJpegBuffer(160, 120));
    fs.writeFileSync(path.join(incomingDir, 'IMG_002.jpg'), await makeJpegBuffer(160, 120));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards.length).toBe(2);

    const workInvNo = generateArtworkInvNo('2026');
    const workEntry = {
      invNo: workInvNo,
      title: 'Dwa Horyzonty',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Olej na płótnie',
      heightCm: 100,
      widthCm: 120,
      depthCm: null,
      dimensionsRaw: '100 × 120 cm',
      copyright: '© Katarzyna Kobro',
    };

    const plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'museum',
          showKind: 'duo',
          year: '2026',
          showTitle: 'Podwójne Światło',
          venue: 'Example Museum',
          city: 'Łódź',
          country: 'Polska',
          curator: ['Jan Kowalski'],
          photographer: 'Anna Nowak',
          credit: 'Photo: Anna Nowak',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: workEntry,
            shotVariant: 'crop',
          },
          {
            cardId: cards[1].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [workEntry],
          },
        ],
      },
      cards,
    );

    expect(plan.validation.valid).toBe(true);
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: stagingDir,
    });

    // (i) Read metadata directly off the written archive files via ExifTool
    const writtenImageOps = plan.operations.filter((o) => o.action === 'embed_and_copy');
    expect(writtenImageOps.length).toBe(2);
    for (const op of writtenImageOps) {
      const rawTags = await engine.readRawTags(op.targetPath);
      const parsed = parseDualLayerMetadata(rawTags);
      expect(parsed.eventKind).toBe('museum');
      expect(parsed.showKind).toBe('duo');
      expect(parsed.country).toBe('Polska');
      expect(parsed.city).toBe('Łódź');
      expect(parsed.venue).toBe('Example Museum');
      expect(parsed.eventTitle).toBe('Podwójne Światło');

      expect(rawTags['XMP-teka:EventKind']).toBe('museum');
      expect(rawTags['XMP-teka:EventComposition']).toBe('duo');

      const subjects = rawTags['XMP-dc:Subject'];
      const kwList = Array.isArray(subjects) ? subjects : subjects ? [subjects] : [];
      expect(kwList).not.toContain('event:museum');
      expect(kwList).not.toContain('show:duo');
    }

    const legacyParsed = parseDualLayerMetadata({
      'XMP-dc:Subject': ['event:museum', 'show:duo'],
    });
    expect(legacyParsed.eventKind).toBe('museum');
    expect(legacyParsed.showKind).toBe('duo');

    // Open archive via ArchiveService, verify exhibitions index, summary, eventKind filter, and CSV
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      expect(summary.eventKinds).toEqual(['museum']);

      const events = svc.listEvents();
      expect(events.length).toBe(1);
      expect(events[0].kind).toBe('museum');
      expect(events[0].composition).toBe('duo');
      expect(events[0].country).toBe('Polska');

      expect(svc.listStacks({ eventKind: 'museum' }).length).toBe(2);
      expect(svc.listStacks({ eventKind: 'fair' }).length).toBe(0);

      // Day-2 edit via saveStackMetadata updates eventKind, showKind, country symmetrically
      const allStacks = svc.listStacks({});
      const viewStack = allStacks.find((s) => s.assetRole === 'exhibition_view')!;
      await svc.saveStackMetadata(viewStack.shotKey, {
        ...viewStack.metadata!,
        eventKind: 'fair',
        showKind: 'group',
        country: 'Niemcy',
      });
      expect(svc.listStacks({ eventKind: 'fair' }).length).toBe(1);
      expect(svc.listStacks({ eventKind: 'museum' }).length).toBe(1);

      // (ii) CSV export contains event_kind and show_kind columns next to exhibition
      const csvPath = path.join(tmpRoot, 'inventory.csv');
      const csvRes = await svc.exportCsv(null, csvPath);
      expect(csvRes.rowCount).toBe(2);
      const csvRaw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
      const lines = csvRaw.trim().split(/\r?\n/);
      const headers = lines[0].split(',');
      const exhibIdx = headers.indexOf('exhibition');
      expect(exhibIdx).toBeGreaterThan(-1);
      expect(headers[exhibIdx + 1]).toBe('event_kind');
      expect(headers[exhibIdx + 2]).toBe('show_kind');
      expect(headers).toContain('country');

      const dataText = lines.slice(1).join('\n');
      expect(dataText).toContain(',museum,duo,');
      expect(dataText).toContain(',fair,group,');
      expect(dataText).toContain('Polska');
      expect(dataText).toContain('Niemcy');
    } finally {
      await svc.close();
    }
  });
});
