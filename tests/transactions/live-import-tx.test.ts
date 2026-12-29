import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Maria Gilissen',
  eventName: 'Live Import Transaction',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

/** `commitImport` builds its own adapter, so the failure is injected on the class it is built from. */
const adapterPrototype = Object.getPrototypeOf(createDefaultPlatformAdapter()) as PlatformAdapter;

describe('P-8: the live import commit runs through the vault transaction engine', () => {
  let tmpRoot: string;
  let vault: string;
  let importsRoot: string;
  let id: string;

  beforeEach(async () => {
    tmpRoot = createTempDir('teka-live-import-tx-');
    // The staging counts must see this test's imports only (the macOS adapter ignores XDG_CACHE_HOME).
    const cacheDir = path.join(tmpRoot, 'cache');
    vi.spyOn(adapterPrototype, 'getCacheBaseDir').mockImplementation(() => cacheDir);
    vault = path.join(tmpRoot, 'vault');
    const delivery = path.join(tmpRoot, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    for (const n of [1, 2]) {
      await sharp({
        create: { width: 96 + n, height: 64, channels: 3, background: { r: 60 * n, g: 80, b: 160 } },
      })
        .jpeg()
        .toFile(path.join(delivery, `shot-00${n}.jpg`));
    }

    const record = createSession({
      vault,
      branch: 'event',
      context: CONTEXT,
      dateIso: '2026-05-04T10:00:00.000Z',
    });
    importsRoot = path.join(vault, 'imports');
    id = record.id;
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    const cards = await deriveSessionCards(importsRoot, id);
    for (const [index, card] of cards.entries()) {
      decideShot(importsRoot, id, card.cardId, 'artwork');
      describeShot(importsRoot, id, card.cardId, {
        workTitle: `Piece ${index + 1}`,
        shotVariant: 'wall',
      });
    }
    setStage(importsRoot, id, 'describe');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempDir(tmpRoot);
  });

  function archived(): string[] {
    return (fs.readdirSync(vault, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(vault, path.join(entry.parentPath, entry.name)))
      .filter((rel) => !rel.startsWith('imports') && !rel.startsWith('.teka'))
      .sort();
  }

  const ingestStagingDirs = (): string[] => {
    const root = path.join(createDefaultPlatformAdapter().getCacheBaseDir(), 'staging');
    return fs.existsSync(root) ? fs.readdirSync(root).filter((n) => n.startsWith('ingest-')) : [];
  };

  /** Places the first file, then fails the second one. Returns the plan that was interrupted. */
  async function interruptSecondFile(): Promise<{ planId: string; targets: number }> {
    const planned = await planImport(importsRoot, id);
    const realReplace = adapterPrototype.coordinatedReplace;
    let calls = 0;
    const spy = vi
      .spyOn(adapterPrototype, 'coordinatedReplace')
      .mockImplementation(async function (this: PlatformAdapter, staged, target) {
        calls += 1;
        if (calls === 2) throw new Error('injected failure of the second file');
        await realReplace.call(this, staged, target);
      });
    await expect(commitImport(importsRoot, id, planned.planId)).rejects.toThrow(
      /injected failure of the second file.*“Finish saving” or “Put everything back”/s,
    );
    spy.mockRestore();
    expect(archived()).toHaveLength(1);
    expect(ingestStagingDirs()).toHaveLength(1);
    return { planId: planned.planId, targets: planned.summary.willWrite };
  }

  /** The app after a restart: opens the vault and finds the record the import left. */
  async function recover(action: 'resume' | 'rollback'): Promise<void> {
    const service = new ArchiveService();
    try {
      await service.openArchive(vault);
      const pending = service.listPendingRecoveryTransactions();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ txType: 'ingest', doneCount: 1 });
      await service.recoverTransaction(pending[0].txId, action);
      expect(service.listPendingRecoveryTransactions()).toEqual([]);
    } finally {
      await service.close();
    }
  }

  it('Rollback after a failed second file leaves no orphan, and the import can be committed again', async () => {
    const { planId, targets } = await interruptSecondFile();

    // Committing around the interrupted transaction would number a second copy: it is refused.
    await expect(commitImport(importsRoot, id, planId)).rejects.toThrow(/has to be settled first/);
    expect(archived()).toHaveLength(1);

    await recover('rollback');
    expect(archived()).toEqual([]);
    expect(ingestStagingDirs()).toEqual([]);

    const result = await commitImport(importsRoot, id, planId);
    expect(result.filesWritten).toBe(targets);
    expect(archived()).toHaveLength(targets);
    expect(getSession(importsRoot, id).stage).toBe('committed');
  }, 120000);

  it('Resume finishes the import from the surviving staging, with no numbered copies', async () => {
    const { planId, targets } = await interruptSecondFile();

    await recover('resume');
    const afterResume = archived();
    expect(afterResume).toHaveLength(targets);
    expect(ingestStagingDirs()).toEqual([]);

    const result = await commitImport(importsRoot, id, planId);
    expect(result.filesWritten).toBe(0);
    expect(archived()).toEqual(afterResume);
    expect(getSession(importsRoot, id).stage).toBe('committed');
  }, 120000);
});
