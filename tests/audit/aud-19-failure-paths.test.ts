import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { WalTransactionEngine } from '../../src/core/transactions/tx-engine';
import { OpsDb } from '../../src/core/db/ops-db';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('AUD-19: High-risk failure paths — unreadable ingest file, WAL metadata_write rollback via coordinatedReplace', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-aud19-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('aborts ingest cleanly in Phase 1 when one incoming file is corrupt/unreadable without writing anything into archive or touching input', async () => {
    const incoming = path.join(tmpRoot, 'in-corrupt');
    const archive = path.join(tmpRoot, 'arc-corrupt');
    const cache = path.join(tmpRoot, 'cache-corrupt');
    fs.mkdirSync(incoming, { recursive: true });
    fs.mkdirSync(archive, { recursive: true });

    fs.writeFileSync(path.join(incoming, 'GOOD_01.jpg'), await makeJpegBuffer(120, 90));
    fs.writeFileSync(path.join(incoming, 'BAD_02.jpg'), Buffer.from('not-a-valid-jpeg-at-all'));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cache });
    const cards = await scanIncomingFolder(incoming, platform);
    const work = {
      invNo: generateArtworkInvNo('2026'),
      title: 'Test',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Oil',
      heightCm: 50,
      widthCm: 60,
      depthCm: null,
      dimensionsRaw: '50 × 60 cm',
      copyright: null,
    };

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        studio: {
          year: '2026',
          photographer: 'Katarzyna Kobro',
          credit: '',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil',
          defaultCopyright: '',
        },
        items: cards.map((c, idx) => ({
          cardId: c.cardId,
          classification: 'artwork',
          artwork: work,
          shotVariant: idx === 0 ? 'crop' : 'detail',
        })),
      },
      cards,
    );

    const goodCard = cards.find((c) => c.files.some((f) => f.fileNameNfc === 'GOOD_01.jpg'));
    const badCard = cards.find((c) => c.files.some((f) => f.fileNameNfc === 'BAD_02.jpg'));
    if (!goodCard || !badCard) throw new Error('Expected GOOD_01.jpg and BAD_02.jpg cards');

    const execResult = await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cache, 'staging'),
    });

    expect(execResult.filesWritten).toBeGreaterThanOrEqual(1);
    expect(execResult.committedCardIds).toEqual([goodCard.cardId]);
    expect(execResult.failedCards).toHaveLength(1);
    expect(execResult.failedCards?.[0].cardId).toBe(badCard.cardId);
    expect(execResult.failedCards?.[0].reason).toMatch(/BAD_02\.jpg/i);

    // Valid card's files are archived while corrupt card leaves zero files in archive
    const goodTargets = plan.operations
      .filter((op) => op.cardId === goodCard.cardId)
      .map((op) => op.targetPath);
    const badTargets = plan.operations
      .filter((op) => op.cardId === badCard.cardId)
      .map((op) => op.targetPath);
    expect(goodTargets.length).toBeGreaterThanOrEqual(1);
    expect(goodTargets.every((p) => fs.existsSync(p))).toBe(true);
    expect(badTargets.every((p) => !fs.existsSync(p))).toBe(true);
    // Input folder MUST still contain both files untouched
    expect(fs.readdirSync(incoming).sort()).toEqual(['BAD_02.jpg', 'GOOD_01.jpg']);
  });

  it('rolls back mid-COMMITTING metadata_write via platform.coordinatedReplace and restores original bytes', async () => {
    const archive = path.join(tmpRoot, 'arc-rb');
    const cache = path.join(tmpRoot, 'cache-rb');
    fs.mkdirSync(archive, { recursive: true });

    const f1 = path.join(archive, '26_rb_50x60cm_crop.jpg');
    const f2 = path.join(archive, '26_rb_50x60cm_detail.jpg');
    const orig1 = await makeJpegBuffer(120, 90, { r: 200, g: 50, b: 50 });
    const orig2 = await makeJpegBuffer(120, 90, { r: 50, g: 150, b: 200 });
    fs.writeFileSync(f1, orig1);
    fs.writeFileSync(f2, orig2);

    const base = createDefaultPlatformAdapter({ cacheBaseDirOverride: cache });
    const replaceSpy = vi.fn(async (s: string, t: string) => base.coordinatedReplace(s, t));
    const spyPlatform: PlatformAdapter = {
      platformName: base.platformName,
      getCacheBaseDir: () => base.getCacheBaseDir(),
      getDataBaseDir: () => base.getCacheBaseDir(),
      getConfigBaseDir: () => base.getConfigBaseDir(),
      statEntry: (p) => base.statEntry(p),
      disableDatalessMaterializationForThread: () => base.disableDatalessMaterializationForThread(),
      coordinatedReplace: replaceSpy,
      coordinatedMove: (s, d) => base.coordinatedMove(s, d),
    };

    const ops = new OpsDb(path.join(cache, 'ops.sqlite'));
    const txEngine = new WalTransactionEngine({
      ops,
      platform: spyPlatform,
      exiftool: engine,
      stagingRootDir: path.join(cache, 'staging'),
      backupRootDir: path.join(cache, 'backup'),
    });

    const meta = {
      assetType: 'artwork' as const,
      shotVariant: 'crop',
      artworks: [
        {
          invNo: generateArtworkInvNo('2026'),
          title: 'Rollback Check',
          creator: 'Katarzyna Kobro',
          year: '2026',
          medium: 'Oil',
          heightCm: 50,
          widthCm: 60,
          depthCm: null,
          dimensionsRaw: '50 × 60 cm',
          copyright: null,
        },
      ],
      eventTitle: null,
      venue: null,
      city: null,
      country: null,
      curator: null,
      photographer: null,
      credit: null,
      copyright: null,
      destinations: [],
      autoGeneratedJpeg: false,
      captionExtra: null,
      documentId: null,
      instanceId: null,
    };

    try {
      await expect(
        txEngine.execute(
          'metadata_save',
          [
            { opType: 'metadata_write', sourcePath: f1, targetPath: f1, metadata: meta },
            { opType: 'metadata_write', sourcePath: f2, targetPath: f2, metadata: meta },
          ],
          { simulateCrashAt: 'mid_committing' },
        ),
      ).rejects.toThrow(/SIMULATED_CRASH_MID_COMMITTING/);

      const pending = txEngine.listPendingRecoveryTransactions();
      expect(pending.length).toBe(1);

      const callsBeforeRollback = replaceSpy.mock.calls.length;
      await txEngine.recoverTransaction(pending[0].txId, 'rollback');
      // Rollback MUST use platform.coordinatedReplace (not raw copyFile!)
      expect(replaceSpy.mock.calls.length).toBeGreaterThan(callsBeforeRollback);
      expect(fs.readFileSync(f1).equals(orig1)).toBe(true);
      expect(fs.readFileSync(f2).equals(orig2)).toBe(true);
    } finally {
      ops.close();
    }

    // Also verify ArchiveService opens clean archive without throwing
    const svc = new ArchiveService(base, engine);
    try {
      const s = await svc.openArchive(archive);
      expect(s.totalStacks).toBe(2);
    } finally {
      await svc.close();
    }
  });
});
