import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  deriveEventComposition,
  isSelfPersonName,
} from '../../src/shared/event-participants';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 4: With artists chip participants, derived composition & event_participants persistence', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-event-participants-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('derives solo/duo/group from participant count and persists event_participants through real ingest, rescan, edit, and cache rebuild', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const deliveryAnna = path.join(tmpRoot, 'delivery-anna');
    const deliveryShow1 = path.join(tmpRoot, 'delivery-show1');
    const deliveryShow2 = path.join(tmpRoot, 'delivery-show2');
    const deliverySelf = path.join(tmpRoot, 'delivery-self');

    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(deliveryAnna, { recursive: true });
    fs.mkdirSync(deliveryShow1, { recursive: true });
    fs.mkdirSync(deliveryShow2, { recursive: true });
    fs.mkdirSync(deliverySelf, { recursive: true });

    fs.writeFileSync(path.join(deliveryAnna, 'ANNA_01.jpg'), await makeJpegBuffer(400, 300));
    fs.writeFileSync(path.join(deliveryShow1, 'SHOW1_01.jpg'), await makeJpegBuffer(400, 300));
    fs.writeFileSync(path.join(deliveryShow2, 'SHOW2_01.jpg'), await makeJpegBuffer(400, 300));
    fs.writeFileSync(path.join(deliverySelf, 'SELF_01.jpg'), await makeJpegBuffer(400, 300));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);

      // 1. Ingest a work by Anna Nowak first so the DB people index actually contains her
      const annaCards = await svc.scanIncomingFolder(deliveryAnna);
      const annaPlanHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: deliveryAnna,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'studio',
          year: '2026',
          artistName: 'Anna Nowak',
        },
        items: [
          {
            cardId: annaCards[0].cardId,
            classification: 'artwork',
            artwork: {
              invNo: '',
              title: 'Obraz Anny',
              creator: 'Anna Nowak',
              year: '2026',
              medium: 'Olej',
              heightCm: 50,
              widthCm: 60,
              depthCm: null,
              dimensionsRaw: '50 × 60 cm',
              copyright: null,
            },
          },
        ],
      });
      const annaPlan = svc.getPendingIngestPlan(annaPlanHandle.planId);
      if (!annaPlan) throw new Error('pending ingest plan evicted');
      await svc.executeIngest(annaPlanHandle.planId);

      // Verify suggestions come directly from the real SQLite database
      expect(svc.searchPeople('ann')).toContain('Anna Nowak');
      expect(svc.searchPeople('now')).toContain('Anna Nowak');

      // 2. One accepted name -> events.composition = 'duo' and 1 row in event_participants
      const show1Cards = await svc.scanIncomingFolder(deliveryShow1);
      const show1PlanHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: deliveryShow1,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Spotkanie',
          venue: 'Galeria A',
          eventParticipants: [{ name: 'Anna Nowak', isSelf: false }],
        },
        items: [{ cardId: show1Cards[0].cardId, classification: 'view' }],
      });
      const show1Plan = svc.getPendingIngestPlan(show1PlanHandle.planId);
      if (!show1Plan) throw new Error('pending ingest plan evicted');
      await svc.executeIngest(show1PlanHandle.planId);

      let ev1 = svc.listEvents().find((e) => e.title === 'Spotkanie')!;
      expect(ev1.composition).toBe('duo');
      expect(ev1.participants).toEqual([{ name: 'Anna Nowak', isSelf: false }]);

      // 3. Two accepted names -> events.composition = 'group' and 2 rows
      const show2Cards = await svc.scanIncomingFolder(deliveryShow2);
      const show2PlanHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: deliveryShow2,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Trzy Glosy',
          venue: 'Galeria B',
          eventParticipants: [
            { name: 'Anna Nowak', isSelf: false },
            { name: 'Jan Kowalski', isSelf: false },
          ],
        },
        items: [{ cardId: show2Cards[0].cardId, classification: 'view' }],
      });
      const show2Plan = svc.getPendingIngestPlan(show2PlanHandle.planId);
      if (!show2Plan) throw new Error('pending ingest plan evicted');
      await svc.executeIngest(show2PlanHandle.planId);

      let ev2 = svc.listEvents().find((e) => e.title === 'Trzy Glosy')!;
      expect(ev2.composition).toBe('group');
      expect(ev2.participants?.map((p) => p.name)).toEqual(['Anna Nowak', 'Jan Kowalski']);

      // 4. Own name only -> duo with is_self = 1 (never solo, never rejected)
      const selfName = 'Katarzyna Kobro';
      expect(isSelfPersonName('katarzyna kobro', [selfName])).toBe(true);
      const selfCards = await svc.scanIncomingFolder(deliverySelf);
      const selfPlanHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: deliverySelf,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Autoportret',
          venue: 'Galeria C',
          artistName: selfName,
          eventParticipants: [{ name: selfName, isSelf: true }],
        },
        items: [{ cardId: selfCards[0].cardId, classification: 'view' }],
      });
      const selfPlan = svc.getPendingIngestPlan(selfPlanHandle.planId);
      if (!selfPlan) throw new Error('pending ingest plan evicted');
      await svc.executeIngest(selfPlanHandle.planId);

      const evSelf = svc.listEvents().find((e) => e.title === 'Autoportret')!;
      expect(evSelf.composition).toBe('duo');
      expect(evSelf.participants).toEqual([{ name: 'Katarzyna Kobro', isSelf: true }]);

      // 5. Removing chips re-derives composition: Trzy Glosy (2 -> 1 -> 0)
      const show2Stack = svc
        .listStacks({})
        .find((s) => s.metadata?.eventTitle === 'Trzy Glosy')!;
      await svc.saveStackMetadata(show2Stack.shotKey, {
        ...show2Stack.metadata!,
        eventParticipants: [{ name: 'Anna Nowak', isSelf: false }],
        showKind: deriveEventComposition([{ name: 'Anna Nowak' }]),
      });
      ev2 = svc.listEvents().find((e) => e.title === 'Trzy Glosy')!;
      expect(ev2.composition).toBe('duo');
      expect(ev2.participants).toEqual([{ name: 'Anna Nowak', isSelf: false }]);

      const show2StackAfter1 = svc
        .listStacks({})
        .find((s) => s.metadata?.eventTitle === 'Trzy Glosy')!;
      await svc.saveStackMetadata(show2StackAfter1.shotKey, {
        ...show2StackAfter1.metadata!,
        eventParticipants: [],
        showKind: deriveEventComposition([]),
      });
      ev2 = svc.listEvents().find((e) => e.title === 'Trzy Glosy')!;
      expect(ev2.composition).toBe('solo');
      expect(ev2.participants).toBeUndefined();

      // 6. Round-trip after rescanArchive()
      await svc.rescanArchive();
      ev1 = svc.listEvents().find((e) => e.title === 'Spotkanie')!;
      expect(ev1.composition).toBe('duo');
      expect(ev1.participants).toEqual([{ name: 'Anna Nowak', isSelf: false }]);
      expect(svc.listEvents().find((e) => e.title === 'Autoportret')?.participants).toEqual([
        { name: 'Katarzyna Kobro', isSelf: true },
      ]);
    } finally {
      await svc.close();
    }

    // 7. Reopen archive after wiping disposable SQLite cache -> full XMP reconstruction
    const cachePaths = resolveArchiveCachePaths(cacheDir, archiveDir);
    fs.rmSync(cachePaths.archiveCacheDir, { recursive: true, force: true });

    const svcReopened = new ArchiveService(platform, engine);
    try {
      await svcReopened.openArchive(archiveDir);
      const events = svcReopened.listEvents();
      const reopenedSpotkanie = events.find((e) => e.title === 'Spotkanie')!;
      const reopenedTrzy = events.find((e) => e.title === 'Trzy Glosy')!;
      const reopenedSelf = events.find((e) => e.title === 'Autoportret')!;

      expect(reopenedSpotkanie.composition).toBe('duo');
      expect(reopenedSpotkanie.participants).toEqual([{ name: 'Anna Nowak', isSelf: false }]);
      expect(reopenedTrzy.composition).toBe('solo');
      expect(reopenedTrzy.participants).toBeUndefined();
      expect(reopenedSelf.composition).toBe('duo');
      expect(reopenedSelf.participants).toEqual([{ name: 'Katarzyna Kobro', isSelf: true }]);
      expect(svcReopened.searchPeople('jan')).toEqual([]); // Jan Kowalski was removed from Trzy Glosy
      expect(svcReopened.searchPeople('ann')).toContain('Anna Nowak');
    } finally {
      await svcReopened.close();
    }
  });
});
