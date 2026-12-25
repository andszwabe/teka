import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildCleanLegacyTokensArgs,
  buildKeywordPatchArgs,
  buildUndoLegacyCleanupArgs,
} from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { extractRawKeywordSets, parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { cleanupTempDir, createTempDir, make16BitTiffBuffer, makeJpegBuffer } from '../fixtures/helpers';
import {
  LEGACY_TOKENS_SIX,
  LOOKALIKE_FOREIGN_KEYWORDS_FIVE,
  seedExternalExifTool,
} from '../fixtures/metadata-fixtures';

describe('Test #2: XMP-dc:Subject & IPTC:Keywords pair integrity and digest sync', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-pair-integrity-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('adds, deduplicates via -api NoDups, and removes Polish UTF-8 keywords with identical Subject/Keywords order and synced IPTCDigest on JPEG and TIFF', async () => {
    const files = [
      { ext: '.jpg', path: path.join(tmpRoot, 'pair.jpg') },
      { ext: '.tif', path: path.join(tmpRoot, 'pair.tif') },
    ];
    fs.writeFileSync(files[0].path, await makeJpegBuffer(140, 100));
    fs.writeFileSync(files[1].path, await make16BitTiffBuffer(140, 100));

    for (const file of files) {
      const staged1 = path.join(tmpRoot, `step1${file.ext}`);
      const addArgs = buildKeywordPatchArgs({
        add: ['Łódź', 'Żółć', 'Światło', 'łódź', 'Pejzaż'],
      });
      const res1 = await engine.writeMetadataToStaging(file.path, staged1, addArgs, undefined, {
        strictWarnings: true,
      });
      expect(res1.warnings).toEqual([]);

      const raw1 = await engine.readRawTags(staged1);
      const sets1 = extractRawKeywordSets(raw1);
      expect(sets1.xmpSubject).toEqual(['Łódź', 'Żółć', 'Światło', 'Pejzaż']);
      expect(sets1.iptcKeywords).toEqual(['Łódź', 'Żółć', 'Światło', 'Pejzaż']);
      expect(raw1['Photoshop:IPTCDigest']).toBeTruthy();
      expect(raw1['Photoshop:IPTCDigest']).toBe(raw1['File:CurrentIPTCDigest']);

      // Re-adding an existing keyword + duplicate in-batch casing + a new one must not duplicate
      const staged2 = path.join(tmpRoot, `step2${file.ext}`);
      const addDupArgs = buildKeywordPatchArgs(
        { add: ['Żółć', 'Studio', 'studio'] },
        sets1,
      );
      await engine.writeMetadataToStaging(staged1, staged2, addDupArgs, undefined, {
        strictWarnings: true,
      });
      const raw2 = await engine.readRawTags(staged2);
      const sets2 = extractRawKeywordSets(raw2);
      expect(sets2.xmpSubject).toEqual(['Łódź', 'Żółć', 'Światło', 'Pejzaż', 'Studio']);
      expect(sets2.iptcKeywords).toEqual(sets2.xmpSubject);
      expect(raw2['Photoshop:IPTCDigest']).toBe(raw2['File:CurrentIPTCDigest']);

      // Remove one keyword cleanly while keeping order of remaining keywords
      const staged3 = path.join(tmpRoot, `step3${file.ext}`);
      const remArgs = buildKeywordPatchArgs({ remove: ['Żółć'] });
      await engine.writeMetadataToStaging(staged2, staged3, remArgs, undefined, {
        strictWarnings: true,
      });
      const raw3 = await engine.readRawTags(staged3);
      const sets3 = extractRawKeywordSets(raw3);
      expect(sets3.xmpSubject).toEqual(['Łódź', 'Światło', 'Pejzaż', 'Studio']);
      expect(sets3.iptcKeywords).toEqual(sets3.xmpSubject);
      expect(raw3['Photoshop:IPTCDigest']).toBe(raw3['File:CurrentIPTCDigest']);
    }
  });

  it('migrates legacy v0.1.1 tokens to XMP-teka:* cleanly, preserves look-alikes, and supports verbatim undo args', async () => {
    const legacyJpg = path.join(tmpRoot, 'legacy-cleanup.jpg');
    fs.writeFileSync(legacyJpg, await makeJpegBuffer(140, 100));

    const seedArgs: string[] = [];
    for (const kw of [...LEGACY_TOKENS_SIX, ...LOOKALIKE_FOREIGN_KEYWORDS_FIVE]) {
      seedArgs.push(`-XMP-dc:Subject+=${kw}`, `-IPTC:Keywords+=${kw}`);
    }
    seedArgs.push('-Photoshop:IPTCDigest=new');
    await seedExternalExifTool(legacyJpg, seedArgs);

    const beforeRaw = await engine.readRawTags(legacyJpg);
    const beforeSets = extractRawKeywordSets(beforeRaw);

    const cleanArgs = buildCleanLegacyTokensArgs(beforeRaw);
    expect(cleanArgs.length).toBeGreaterThan(0);

    const cleanedJpg = path.join(tmpRoot, 'legacy-cleaned.jpg');
    await engine.writeMetadataToStaging(legacyJpg, cleanedJpg, cleanArgs, undefined, {
      strictWarnings: true,
    });

    const afterRaw = await engine.readRawTags(cleanedJpg);
    const afterSets = extractRawKeywordSets(afterRaw);
    expect(afterSets.xmpSubject).toEqual([...LOOKALIKE_FOREIGN_KEYWORDS_FIVE]);
    expect(afterSets.iptcKeywords).toEqual([...LOOKALIKE_FOREIGN_KEYWORDS_FIVE]);
    expect(afterRaw['Photoshop:IPTCDigest']).toBe(afterRaw['File:CurrentIPTCDigest']);

    const parsedAfter = parseDualLayerMetadata(afterRaw);
    expect(parsedAfter.assetType).toBe('artwork');
    expect(parsedAfter.shotVariant).toBe('wall');
    expect(parsedAfter.destinations).toEqual(['website']);
    expect(parsedAfter.eventKind).toBe('gallery');
    expect(parsedAfter.showKind).toBe('solo');

    // Undo restores removed legacy tokens verbatim without duplicating look-alikes
    const undoArgs = buildUndoLegacyCleanupArgs({
      before: beforeSets,
      after: afterSets,
    });
    const undoneJpg = path.join(tmpRoot, 'legacy-undone.jpg');
    await engine.writeMetadataToStaging(cleanedJpg, undoneJpg, undoArgs, undefined, {
      strictWarnings: true,
    });

    const undoneRaw = await engine.readRawTags(undoneJpg);
    const undoneSets = extractRawKeywordSets(undoneRaw);
    expect(undoneSets.xmpSubject).toEqual([
      ...LOOKALIKE_FOREIGN_KEYWORDS_FIVE,
      ...LEGACY_TOKENS_SIX,
    ]);
    expect(undoneSets.iptcKeywords).toEqual(undoneSets.xmpSubject);
    expect(undoneRaw['Photoshop:IPTCDigest']).toBe(undoneRaw['File:CurrentIPTCDigest']);
  });
});
