import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import type { IngestRequest } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * R-09 / P-4: the ingest plan is identified, not shipped. The plan lives in the main process (bounded,
 * single-use); execute re-validates occupancy against the disk before the first op, and the commit is
 * create-if-absent — so a file that appears between "Review Summary" and "Commit" is refused, never
 * overwritten.
 */
describe('Ingest plan identity and the occupancy re-check', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-plan-identity-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function request(
    inputFolder: string,
    targetArchiveRoot: string,
    cardId: string,
  ): IngestRequest {
    return {
      branch: 'exhibition',
      inputFolder,
      targetArchiveRoot,
      exhibition: {
        showKind: 'solo',
        year: '2026',
        showTitle: 'Repassage',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: [],
        photographer: 'Jan Kowalski',
        credit: 'Fot. Jan Kowalski',
      },
      items: [
        {
          cardId,
          classification: 'artwork',
          shotVariant: 'wall',
          artwork: {
            invNo: generateArtworkInvNo('2026'),
            title: 'Laka noca',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'oil on canvas',
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: null,
          },
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };
  }

  async function makeMasterJpeg(dir: string, name: string): Promise<string> {
    fs.mkdirSync(dir, { recursive: true });
    const jpegPath = path.join(dir, name);
    await makeJpegBuffer(400, 300, { r: 10, g: 20, b: 30 }); // shape check only
    await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .jpeg()
      .toFile(jpegPath);
    return jpegPath;
  }

  it('the service plans by handle: the renderer receives a planId and a summary, not the payload', async () => {
    const caseDir = path.join(tmpRoot, 'handle');
    const inputFolder = await makeMasterJpeg(path.join(caseDir, 'incoming'), 'IMG_0001.jpg');
    const vault = path.join(caseDir, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(caseDir, 'cache'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(vault);
      const cards = await scanIncomingFolder(path.dirname(inputFolder), platform);
      expect(cards).toHaveLength(1);
      if (cards[0].files.length === 0) {
        throw new Error(`scanner produced no files: ${JSON.stringify(cards[0])}`);
      }
      const handle = await svc.planIngest(
        request(path.dirname(inputFolder), vault, cards[0].cardId),
      );
      expect(handle.planId).toMatch(/[0-9a-f-]{36}/);
      expect(handle.summary.validation.valid).toBe(true);
      expect(handle.summary.operationCount).toBeGreaterThan(0);
      // The plan itself is inspectable in the main process — but nothing shipped it over IPC.
      expect(svc.getPendingIngestPlan(handle.planId)?.operations.length).toBe(
        handle.summary.operationCount,
      );
    } finally {
      await svc.close();
    }
  });

  it('a file created between plan and execute is refused, not overwritten', async () => {
    const caseDir = path.join(tmpRoot, 'race');
    const inputFolder = await makeMasterJpeg(path.join(caseDir, 'incoming'), 'IMG_0002.jpg');
    const vault = path.join(caseDir, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(caseDir, 'cache'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(vault);
      const cards = await scanIncomingFolder(path.dirname(inputFolder), platform);
      expect(cards).toHaveLength(1);
      const handle = await svc.planIngest(
        request(path.dirname(inputFolder), vault, cards[0].cardId),
      );
      const plan = svc.getPendingIngestPlan(handle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);

      // The race: a file lands on one of the planned targets AFTER the plan was built.
      const target = plan.operations[0].targetPath;
      const intruderBytes = Buffer.from('not the ingest output');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, intruderBytes);

      await expect(svc.executeIngest(handle.planId)).rejects.toThrow(/Nothing was imported|same name/i);
      // Not overwritten: the intruder's bytes are exactly what the plan found on arrival.
      expect(fs.readFileSync(target)).toEqual(intruderBytes);

      // Single-use: the plan is gone even though execution was refused.
      await expect(svc.executeIngest(handle.planId)).rejects.toThrow(/Unknown ingest plan/);
    } finally {
      await svc.close();
    }
  });

  it('the commit is create-if-absent even without the plan-identity guard (engine level)', async () => {
    const caseDir = path.join(tmpRoot, 'commit-guard');
    const inputFolder = await makeMasterJpeg(path.join(caseDir, 'incoming'), 'IMG_0003.jpg');
    const vault = path.join(caseDir, 'vault');
    const cards = await scanIncomingFolder(path.dirname(inputFolder), createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(caseDir, 'cache'),
    }));
    const plan = await planIngest(
      request(path.dirname(inputFolder), vault, cards[0].cardId),
      cards,
      [],
      {},
    );
    expect(plan.validation.valid).toBe(true);
    const target = plan.operations[0].targetPath;
    const intruderBytes = Buffer.from('not the ingest output');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, intruderBytes);

    const { executeIngestPlan } = await import('../../src/core/ingest/ingest-engine');
    await expect(
      executeIngestPlan(plan, {
        platform: createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(caseDir, 'cache') }),
        exiftool: engine,
        stagingRootDir: path.join(caseDir, 'cache', 'staging'),
      }),
    ).rejects.toThrow(/Refusing to commit over an existing file/);
    expect(fs.readFileSync(target)).toEqual(intruderBytes);
  });
});
