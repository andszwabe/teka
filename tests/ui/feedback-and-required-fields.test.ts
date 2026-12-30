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
  createDefaultBatchDefaults,
  initializeCardDrafts,
  stackNeedsMetadata,
  updateCardDraft,
} from '../../src/shared/ingest-draft';
import {
  DEFAULT_REQUIRED_FIELDS,
  clearAutofilled,
  getMissingRequiredFieldsForDraft,
  getMissingRequiredFieldsForStack,
  markAutofilled,
} from '../../src/shared/required-fields';
import type { TitleCandidate } from '../../src/shared/title-matcher';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 6: Autofill green tracking and non-blocking required fields', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-feedback-req-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('marks fields autofilled on suggestion acceptance and clears on manual edit', () => {
    let flags = markAutofilled({}, 'venue');
    expect(flags.venue).toBe(true);
    flags = clearAutofilled(flags, 'venue');
    expect(flags.venue).toBeUndefined();

    const defaults = createDefaultBatchDefaults();
    const fakeCard = {
      cardId: 'card-1',
      baseName: 'STUDIO_01',
      relativeDir: '',
      branchHint: null,
      files: [],
      hasRaw: false,
      hasMaster: false,
      hasJpeg: true,
      hasDerivative: true,
      primaryFsPath: '/tmp/STUDIO_01.jpg',
      previewFsPath: '/tmp/STUDIO_01.jpg',
      seq: null,
      seriesTemplate: 'STUDIO_01',
      flags: [],
    };

    let drafts = initializeCardDrafts([fakeCard], defaults);
    const candidate: TitleCandidate = {
      invNo: 'TK-26-0001',
      title: 'Blue Horizon',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Oil on canvas',
      media: ['Oil on canvas'],
      artworkType: 'painting',
      artworkTypes: ['painting'],
      heightCm: 100,
      widthCm: 120,
      depthCm: null,
      dimensionsRaw: '100 × 120 cm',
      copyright: null,
      source: 'archive',
    };

    const accepted = applyCandidateToDraft(drafts['card-1'], candidate);
    expect(accepted.autofilledFields?.workTitle).toBe(true);
    expect(accepted.autofilledFields?.year).toBe(true);
    expect(accepted.autofilledFields?.heightStr).toBe(true);
    expect(accepted.autofilledFields?.widthStr).toBe(true);
    // Medium is composable: the accepted legacy string splits into a material and a support chip label.
    expect(accepted.autofilledChips?.media).toEqual(['oil', 'on canvas']);
    expect(accepted.autofilledChips?.artworkTypes).toEqual(['painting']);

    // Editing workTitle manually clears its autofill mark while keeping untouched fields
    const nextAuto = { ...(accepted.autofilledFields ?? {}) };
    delete nextAuto.workTitle;
    drafts = { ...drafts, 'card-1': accepted };
    drafts = updateCardDraft(drafts, 'card-1', {
      workTitle: 'Blue Horizon (Edited)',
      autofilledFields: nextAuto,
    });
    expect(drafts['card-1'].autofilledFields?.workTitle).toBeUndefined();
    expect(drafts['card-1'].autofilledFields?.year).toBe(true);
  });

  it('flags empty required fields in warnings and Needs Metadata without blocking ingest commit', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const stagingDir = path.join(tmpRoot, 'staging');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(deliveryDir, 'IMG_001.jpg'), await makeJpegBuffer(320, 240));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const settings = svc.getAppSettings();
      expect(settings.requiredFields).toEqual([...DEFAULT_REQUIRED_FIELDS]);

      const cards = await scanIncomingFolder(deliveryDir, platform);
      const defaults = {
        ...createDefaultBatchDefaults(),
        captureType: 'studio' as const,
        year: '',
      };
      let drafts = initializeCardDrafts(cards, defaults);
      // Fill title only — leave year, dimensions, and medium all empty (3 missing required fields)
      drafts = updateCardDraft(drafts, cards[0].cardId, {
        classification: 'artwork',
        workTitle: 'Unfinished Study',
        year: '',
        heightStr: '',
        widthStr: '',
        media: [],
        medium: '',
      });

      const missingDraft = getMissingRequiredFieldsForDraft(
        drafts[cards[0].cardId],
        settings.requiredFields,
      );
      expect(missingDraft).toEqual(['year', 'dimensions', 'medium']);

      const items = buildIngestItemDecisions(cards, drafts, [], defaults);
      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: defaults,
        items,
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');

      expect(plan.validation.valid).toBe(true);
      const warnings = plan.warnings ?? [];
      expect(warnings.some((w) => w.includes('without dimensions') && w.includes('Unfinished Study'))).toBe(true);
      expect(warnings.some((w) => w.includes('without a year') && w.includes('Unfinished Study'))).toBe(true);
      expect(warnings.some((w) => w.includes('without a medium') && w.includes('Unfinished Study'))).toBe(true);

      await executeIngestPlan(plan, {
        platform,
        exiftool: engine,
        stagingRootDir: stagingDir,
      });

      await svc.rescanArchive();
      const stacks = svc.listStacks();
      expect(stacks).toHaveLength(1);
      expect(getMissingRequiredFieldsForStack(stacks[0], settings.requiredFields)).toEqual([
        'dimensions',
        'year',
        'medium',
      ]);
      expect(stackNeedsMetadata(stacks[0], settings.requiredFields)).toBe(true);
      expect(svc.getSummary()?.needsDetailsCount).toBe(1);
      expect(svc.listStacks({ needsDetailsOnly: true })).toHaveLength(1);

      // Updating settings.requiredFields persists and changes what counts as missing
      const updated = svc.saveAppSettings({ ...settings, requiredFields: ['title'] });
      expect(updated.requiredFields).toEqual(['title']);
      expect(svc.getAppSettings().requiredFields).toEqual(['title']);
      expect(stackNeedsMetadata(stacks[0], updated.requiredFields)).toBe(false);
      expect(svc.getSummary()?.needsDetailsCount).toBe(0);
      expect(svc.listStacks({ needsDetailsOnly: true })).toHaveLength(0);
    } finally {
      await svc.close();
    }
  });
});
