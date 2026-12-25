import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  applyCandidateToDraft,
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  initializeCardDrafts,
} from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 5: Works Visible title chips & title-only artworks without invented metadata', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-title-only-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('creates title-only artwork from a view and later links an artwork shot to the SAME row without inventing fields', async () => {
    const viewDeliveryDir = path.join(tmpRoot, 'view-delivery');
    const workDeliveryDir = path.join(tmpRoot, 'work-delivery');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const stagingDir = path.join(tmpRoot, 'staging');
    fs.mkdirSync(viewDeliveryDir, { recursive: true });
    fs.mkdirSync(workDeliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(viewDeliveryDir, 'VIEW_01.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(workDeliveryDir, 'WORK_01.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);

      // Step 1: File an exhibition view with a brand-new title-only work "Nowy obraz"
      const viewCards = await scanIncomingFolder(viewDeliveryDir, platform);
      const titleOnlyEntry: ArtworkObjectEntry = {
        invNo: '',
        title: 'Nowy obraz',
        creator: null,
        year: null,
        medium: null,
        media: [],
        artworkType: null,
        artworkTypes: [],
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        copyright: null,
      };
      const viewPlanHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: viewDeliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Wystawa',
          venue: 'Repassage',
        },
        items: [
          {
            cardId: viewCards[0].cardId,
            classification: 'view',
            viewKind: 'Installation view',
            visibleArtworks: [titleOnlyEntry],
          },
        ],
      });
      const viewPlan = svc.getPendingIngestPlan(viewPlanHandle.planId);
      if (!viewPlan) throw new Error('pending ingest plan evicted');
      await executeIngestPlan(viewPlan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const worksAfterView = svc.listArtworks();
      expect(worksAfterView).toHaveLength(1);
      const created = worksAfterView[0];
      expect(created.title).toBe('Nowy obraz');
      expect(created.year).toBeNull();
      expect(created.creator).toBeNull();
      expect(created.medium).toBeNull();
      expect(created.media).toEqual([]);
      expect(created.artworkType).toBeNull();
      expect(created.artworkTypes).toEqual([]);
      expect(created.heightCm).toBeNull();
      expect(created.widthCm).toBeNull();
      expect(created.depthCm).toBeNull();
      expect(created.dimensionsRaw).toBeNull();
      expect(created.copyright).toBeNull();
      const firstInvNo = created.artworkInvNo;

      // Step 2: Later, artist photographs "Nowy obraz" and describes it in a new studio batch
      // whose batchDefaults carry year='2026' and defaultMedia=['Oil on canvas'].
      // Accepting the autocomplete candidate MUST NOT pretend to know year/dimensions/medium!
      const workCards = await scanIncomingFolder(workDeliveryDir, platform);
      const batchDefaults = {
        ...createDefaultBatchDefaults({
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil on canvas',
          defaultMedia: ['Oil on canvas'],
        }),
        captureType: 'studio' as const,
        year: '2026',
      };
      const candidates = buildTitleCandidates([], svc.listArtworks());
      const drafts = initializeCardDrafts(workCards, batchDefaults);
      const acceptedDraft = applyCandidateToDraft(
        { ...drafts[workCards[0].cardId], classification: 'artwork' },
        candidates[0],
      );

      // Nothing is invented during autocomplete fill
      expect(acceptedDraft.artworkInvNo).toBe(firstInvNo);
      expect(acceptedDraft.workTitle).toBe('Nowy obraz');
      expect(acceptedDraft.year).toBe('');
      expect(acceptedDraft.heightStr).toBe('');
      expect(acceptedDraft.widthStr).toBe('');
      expect(acceptedDraft.depthStr).toBe('');
      expect(acceptedDraft.media).toEqual([]);
      expect(acceptedDraft.medium).toBe('');
      expect(acceptedDraft.artworkTypes).toEqual([]);

      const decisions = buildIngestItemDecisions(
        workCards,
        { [workCards[0].cardId]: acceptedDraft },
        candidates,
        batchDefaults,
      );
      const workPlanHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: workDeliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults,
        items: decisions,
      });
      const workPlan = svc.getPendingIngestPlan(workPlanHandle.planId);
      if (!workPlan) throw new Error('pending ingest plan evicted');
      await executeIngestPlan(workPlan, { platform, exiftool: engine, stagingRootDir: stagingDir });

      // Cold reopen from SQLite to confirm persistence
      await svc.closeArchive();
      await svc.openArchive(archiveDir);

      const worksAfterArtwork = svc.listArtworks();
      // Still ONE artwork row — no duplicate!
      expect(worksAfterArtwork).toHaveLength(1);
      expect(worksAfterArtwork[0].artworkInvNo).toBe(firstInvNo);
      expect(worksAfterArtwork[0].year).toBeNull();
      expect(worksAfterArtwork[0].medium).toBeNull();
      expect(worksAfterArtwork[0].media).toEqual([]);
      expect(worksAfterArtwork[0].heightCm).toBeNull();
      expect(worksAfterArtwork[0].widthCm).toBeNull();
      // Linked to both the installation view and the new dedicated artwork shot
      expect(worksAfterArtwork[0].stackCount).toBe(2);
    } finally {
      await svc.close();
    }
  }, 60_000);
});
