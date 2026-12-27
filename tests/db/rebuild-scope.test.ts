import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { ArchiveService } from '../../src/core/archive-service';
import { buildIngestItemDecisions } from '../../src/shared/ingest-draft';
import { createInitialCardDraft } from '../../src/shared/ingest-draft';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { DualLayerMetadata } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * P-5 slice 2: the derived-index walker rebuilds the NEIGHBOURHOOD of what changed, not the whole
 * archive — and a scoped rebuild leaves the derived tables identical to a full rebuild.
 */
type Snapshot = Record<string, string[]>;

function snapshot(dbPath: string): Snapshot {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const grab = (sql: string) =>
      (raw.prepare(sql).all() as unknown[]).map((r) => JSON.stringify(r)).sort();
    return {
      artworks: grab('SELECT * FROM artworks ORDER BY artwork_inv_no'),
      artwork_references: grab('SELECT * FROM artwork_references'),
      file_artworks: grab('SELECT * FROM file_artworks'),
      events: grab('SELECT * FROM events ORDER BY event_id'),
      artwork_events: grab('SELECT * FROM artwork_events'),
      file_events: grab('SELECT * FROM file_events'),
      event_participants: grab('SELECT * FROM event_participants'),
    };
  } finally {
    raw.close();
  }
}

describe('Per-key derived-index rebuild (P-5 slice 2)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-rebuild-scope-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('a single-file save rescans a bounded neighbourhood and stays equivalent to a full rebuild', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const drop = path.join(tmpRoot, 'drop');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(drop, { recursive: true });

    // 6 artworks x 2 shots, all under one exhibition: 12 files sharing one event.
    const colours = [
      { r: 200, g: 40, b: 30 },
      { r: 40, g: 200, b: 30 },
      { r: 40, g: 40, b: 200 },
      { r: 200, g: 200, b: 30 },
      { r: 200, g: 40, b: 200 },
      { r: 40, g: 200, b: 200 },
    ];
    for (let i = 0; i < 6; i++) {
      fs.writeFileSync(
        path.join(drop, `shot_${i}_a.jpg`),
        await makeJpegBuffer(240, 180, colours[i]),
      );
      fs.writeFileSync(
        path.join(drop, `shot_${i}_b.jpg`),
        await makeJpegBuffer(240, 180, { ...colours[i], g: colours[i].g + 10 }),
      );
    }

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const { scanIncomingFolder } = await import('../../src/core/ingest/ingest-engine');
      const cards = await scanIncomingFolder(drop, platform);
      const defaults = {
        captureType: 'exhibition' as const,
        photographer: 'Jan Kowalski',
        eventName: 'Ciche ogrody',
        credit: 'Fot. Jan Kowalski',
        year: '2026',
      };
      const drafts: Record<string, ReturnType<typeof createInitialCardDraft>> = {};
      for (const card of cards) {
        const m = card.baseName.match(/shot_(\d+)_/);
        if (!m) continue;
        drafts[card.cardId] = {
          ...createInitialCardDraft(defaults),
          classification: 'artwork' as const,
          workTitle: `Praca numer ${m[1]}`,
        };
      }
      const decisions = buildIngestItemDecisions(cards, drafts, [], defaults);
      const handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'group',
          year: '2026',
          showTitle: 'Ciche ogrody',
          venue: 'Galeria Repassage',
          city: 'Warszawa',
          country: 'Polska',
          curator: ['Anna Nowak'],
          photographer: 'Jan Kowalski',
          credit: 'Fot. Jan Kowalski',
          openingDate: '2026-03-01',
          closingDate: '2026-05-02',
        },
        items: decisions,
      });
      expect(svc.getPendingIngestPlan(handle.planId)).toBeTruthy();
      await svc.executeIngest(handle.planId);

      // D-113: the archive index lives in app data keyed by the vault's id — snapshot THAT db.
      const svcDbPath = (svc as unknown as { db: { dbPath: string } }).db.dbPath;
      const stacks = await svc.listStacks();
      const stack = stacks.find((st) => st.files.some((f) => f.fileNameNfc.startsWith('praca-numer-3')));
      expect(stack).toBeTruthy();
      const dbCast = svc as unknown as {
        db: {
          getAllFiles(): Array<{ fileId: string; fileNameNfc: string; metadataJson: string | null }>;
          rebuildDerivedIndexes(): unknown;
        };
      };
      const target = dbCast.db.getAllFiles().find((f) => f.fileNameNfc.startsWith('praca-numer-3'))!;
      const meta = JSON.parse(target.metadataJson!) as DualLayerMetadata;
      // The artworks row derives from the ENTRY's copyright (the work fact), not the file-level one.
      meta.artworks[0].copyright = '© Katarzyna Kobro 2027';

      // The user path: the service's metadata save drives the scoped rebuild.
      await svc.saveStackMetadata(stack!.shotKey, meta);
      const stats = svc.getLastRebuildStats();
      expect(stats).toBeTruthy();

      // Bounded: the neighbourhood is the saved file plus the files sharing its artwork/event —
      // never all 12 files of the archive.
      expect(stats!.filesScanned).toBeLessThan(12);
      expect(stats!.filesScanned).toBeGreaterThanOrEqual(2);
      expect(stats!.artworkRowsWritten).toBeLessThan(6);

      // Equivalent: a full rebuild changes nothing.
      const afterScoped = snapshot(svcDbPath);
      dbCast.db.rebuildDerivedIndexes();
      const afterFull = snapshot(svcDbPath);
      expect(afterScoped).toEqual(afterFull);

      // And the save itself took effect in the derived rows.
      expect(afterFull.artworks.some((r) => r.includes('2027'))).toBe(true);
    } finally {
      await svc.closeArchive();
    }
  });
});
