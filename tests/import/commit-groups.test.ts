import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import {
  cleanupEditedCopies,
  commitImport,
  IMPORT_REPORT_FILE,
  readReport,
} from '../../src/core/import-session/commit';
import {
  assertSpaceForGroups,
  groupPlanOperations,
  type CommitGroup,
} from '../../src/core/import-session/commit-groups';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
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
import { formatPartialCommitCopy } from '../../src/shared/import-wizard-rules';
import type { DualLayerMetadata, IngestOperation, IngestPlan } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const GB = 1024 ** 3;

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Maria Gilissen',
  eventName: 'Grouped Import',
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

const statfsOf = (freeBytes: number) =>
  ({ blocks: 1, bsize: 1, bavail: freeBytes }) as unknown as fs.StatsFs;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('an import commits in groups', () => {
  let tmpRoot: string;
  let vault: string;
  let importsRoot: string;
  let sessionDir: string;
  let id: string;
  let cardIds: string[];

  beforeEach(async () => {
    tmpRoot = createTempDir('teka-commit-groups-');
    const cacheDir = path.join(tmpRoot, 'cache');
    vi.spyOn(adapterPrototype, 'getCacheBaseDir').mockImplementation(() => cacheDir);
    vault = path.join(tmpRoot, 'vault');
    const delivery = path.join(tmpRoot, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    for (const n of [1, 2, 3, 4]) {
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
    sessionDir = path.join(importsRoot, record.folderName);
    id = record.id;
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    const cards = await deriveSessionCards(importsRoot, id);
    cardIds = cards.map((card) => card.cardId);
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
    cleanupTempDir(tmpRoot);
  });

  function archived(): string[] {
    return (fs.readdirSync(vault, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(vault, path.join(entry.parentPath, entry.name)))
      .filter((rel) => !rel.startsWith('imports') && !rel.startsWith('.teka'))
      .sort();
  }

  const contents = (): Record<string, string> =>
    Object.fromEntries(
      archived().map((rel) => [
        rel,
        crypto.createHash('sha256').update(fs.readFileSync(path.join(vault, rel))).digest('hex'),
      ]),
    );

  const markedCards = (): string[] =>
    cardIds.filter((cardId) => getSession(importsRoot, id).shots[cardId]?.committedAt);

  const currentReport = () => readReport(path.join(sessionDir, IMPORT_REPORT_FILE));

  async function planFourFiles(): Promise<{ planId: string; plan: IngestPlan }> {
    const planned = await planImport(importsRoot, id);
    expect(planned.summary.willWrite).toBe(4);
    const plan = getPlannedImport(planned.planId);
    if (!plan) throw new Error('Expected the plan to be stored');
    return { planId: planned.planId, plan };
  }

  it('keeps the groups before a failed one, and the next commit adds only the rest', async () => {
    const { planId, plan } = await planFourFiles();
    const blocked = plan.operations.find((op) => op.cardId === cardIds[2])!.targetPath;
    fs.mkdirSync(path.dirname(blocked), { recursive: true });
    fs.writeFileSync(blocked, 'somebody else');

    let archiveChanges = 0;
    const first = await commitImport(importsRoot, id, planId, {
      groupLimits: { maxFiles: 1, maxBytes: GB },
      onArchiveChanged: () => {
        archiveChanges += 1;
      },
    });
    expect(archiveChanges).toBe(2);
    expect(first).toMatchObject({
      filesWritten: 2,
      committedShots: 2,
      remainingShots: 2, // the failed shot, and the one never tried
      partial: true,
    });
    expect(first.failedCards?.map((failure) => failure.cardId)).toEqual([cardIds[2]]);
    expect(first.stoppedReason).toMatch(/Refusing to commit over an existing file/);
    expect(formatPartialCommitCopy(first).body).toContain(first.stoppedReason);
    expect(currentReport()).toMatchObject({
      filesWritten: 2,
      committedShots: 2,
      remainingShots: 2,
      partial: true,
      resumed: false,
      failedCards: first.failedCards,
      stoppedReason: first.stoppedReason,
    });
    // One pass leaves one report, however many groups it had.
    expect(fs.existsSync(path.join(sessionDir, 'import-report.previous-01.json'))).toBe(false);
    expect(getSession(importsRoot, id).stage).toBe('describe');
    expect(markedCards()).toEqual(cardIds.slice(0, 2));
    expect(fs.readFileSync(blocked, 'utf8')).toBe('somebody else');

    fs.rmSync(blocked);
    const service = new ArchiveService();
    try {
      await service.openArchive(vault);
      expect(service.listPendingRecoveryTransactions()).toEqual([]);
      expect(service.listArtworks().map((work) => work.title).sort()).toEqual(['Piece 1', 'Piece 2']);
    } finally {
      await service.close();
    }

    const before = contents();
    expect(Object.keys(before)).toHaveLength(2);
    const second = await commitImport(importsRoot, id);
    expect(second).toMatchObject({
      filesWritten: 2,
      committedShots: 2,
      remainingShots: 0,
      partial: false,
      failedCards: [],
    });
    expect(second.stoppedReason).toBeUndefined();
    expect(contents()).toMatchObject(before);
    expect(archived()).toEqual(
      plan.operations.map((op) => path.relative(vault, op.targetPath)).sort(),
    );
    expect(currentReport()).toMatchObject({ partial: false, resumed: true, filesWritten: 2 });
    expect(getSession(importsRoot, id).stage).toBe('committed');
    expect(await cleanupEditedCopies(importsRoot, id)).toEqual({ deletedCount: 4, keptFiles: [] });
  }, 120000);

  it.each(['rollback', 'resume'] as const)(
    'an interruption inside the second group leaves the first alone (%s)',
    async (action) => {
      const { planId } = await planFourFiles();
      const realReplace = adapterPrototype.coordinatedReplace;
      let calls = 0;
      const spy = vi
        .spyOn(adapterPrototype, 'coordinatedReplace')
        .mockImplementation(async function (this: PlatformAdapter, staged, target) {
          calls += 1;
          if (calls === 4) throw new Error('injected failure of the fourth file');
          await realReplace.call(this, staged, target);
        });
      await expect(
        commitImport(importsRoot, id, planId, { groupLimits: { maxFiles: 2, maxBytes: GB } }),
      ).rejects.toThrow(/injected failure of the fourth file.*“Finish saving” or “Put everything back”/s);
      spy.mockRestore();

      expect(archived()).toHaveLength(3);
      expect(markedCards()).toEqual(cardIds.slice(0, 2));
      expect(currentReport()).toMatchObject({
        filesWritten: 2,
        committedShots: 2,
        remainingShots: 2,
        partial: true,
      });
      await expect(commitImport(importsRoot, id)).rejects.toThrow(/has to be settled first/);

      const service = new ArchiveService();
      try {
        await service.openArchive(vault);
        const pending = service.listPendingRecoveryTransactions();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({ txType: 'ingest', opCount: 2, doneCount: 1 });
        await service.recoverTransaction(pending[0].txId, action);
      } finally {
        await service.close();
      }
      expect(archived()).toHaveLength(action === 'rollback' ? 2 : 4);

      const again = await commitImport(importsRoot, id);
      expect(again.filesWritten).toBe(action === 'rollback' ? 2 : 0);
      // The first report called the second group failed; whichever way it was settled, it counts now.
      expect(again).toMatchObject({ partial: false, committedShots: 2, remainingShots: 0 });
      expect(currentReport()).toMatchObject({ resumed: true, committedShots: 2, remainingShots: 0 });
      expect(archived()).toHaveLength(4);
      expect(markedCards()).toEqual(cardIds);
      expect(getSession(importsRoot, id).stage).toBe('committed');
    },
    120000,
  );

  const untitle = (index: number): void => {
    describeShot(importsRoot, id, cardIds[index], { workTitle: '' });
  };

  async function works(): Promise<Array<{ invNo: string; folder: string }>> {
    const service = new ArchiveService();
    try {
      await service.openArchive(vault);
      return service
        .listArtworks()
        .map((work) => ({ invNo: work.artworkInvNo, folder: path.basename(work.folderPathNfc ?? '') }))
        .sort((a, b) => a.folder.localeCompare(b.folder));
    } finally {
      await service.close();
    }
  }

  it.each(['rollback', 'resume'] as const)(
    'untitled works of an interrupted group are never archived twice (%s)',
    async (action) => {
      for (const index of cardIds.keys()) untitle(index);
      const { planId, plan } = await planFourFiles();
      const plannedPaths = plan.operations.map((op) => path.relative(vault, op.targetPath)).sort();
      const realReplace = adapterPrototype.coordinatedReplace;
      let calls = 0;
      const spy = vi
        .spyOn(adapterPrototype, 'coordinatedReplace')
        .mockImplementation(async function (this: PlatformAdapter, staged, target) {
          calls += 1;
          if (calls === 4) throw new Error('injected failure of the fourth file');
          await realReplace.call(this, staged, target);
        });
      await expect(
        commitImport(importsRoot, id, planId, { groupLimits: { maxFiles: 2, maxBytes: GB } }),
      ).rejects.toThrow(/“Finish saving” or “Put everything back”/);
      spy.mockRestore();

      const service = new ArchiveService();
      try {
        await service.openArchive(vault);
        const [pending] = service.listPendingRecoveryTransactions();
        await service.recoverTransaction(pending.txId, action);
      } finally {
        await service.close();
      }
      const before = contents();
      const worksBefore = await works();
      expect(worksBefore).toHaveLength(action === 'rollback' ? 2 : 4);

      const again = await commitImport(importsRoot, id);
      expect(again).toMatchObject({
        filesWritten: action === 'rollback' ? 2 : 0,
        committedShots: 2,
        remainingShots: 0,
        partial: false,
      });
      expect(archived()).toEqual(plannedPaths);
      expect(contents()).toMatchObject(before);
      const worksAfter = await works();
      expect(new Set(worksAfter.map((work) => work.invNo)).size).toBe(4);
      expect(worksAfter).toEqual(expect.arrayContaining(worksBefore));
      expect(markedCards()).toEqual(cardIds);
      expect(getSession(importsRoot, id).plannedTargets).toEqual({});
    },
    120000,
  );

  it('counts recovered and newly placed shots together when both are left', async () => {
    for (const index of cardIds.keys()) untitle(index);
    const { planId, plan } = await planFourFiles();
    const reportPath = path.join(sessionDir, IMPORT_REPORT_FILE);
    const realRename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === reportPath) throw new Error('injected crash before the report');
      return realRename(from, to);
    });
    // The first group is in the archive, but neither reported nor marked; the second never ran.
    await expect(
      commitImport(importsRoot, id, planId, { groupLimits: { maxFiles: 2, maxBytes: GB } }),
    ).rejects.toThrow(/injected crash before the report/);
    spy.mockRestore();
    const before = contents();
    expect(Object.keys(before)).toHaveLength(2);
    expect(markedCards()).toEqual([]);

    const again = await commitImport(importsRoot, id);
    expect(again).toMatchObject({
      filesWritten: 2,
      committedShots: 4,
      remainingShots: 0,
      partial: false,
    });
    expect(currentReport()).toMatchObject({ filesWritten: 2, committedShots: 4, remainingShots: 0 });
    expect(archived()).toEqual(
      plan.operations.map((op) => path.relative(vault, op.targetPath)).sort(),
    );
    expect(contents()).toMatchObject(before);
    expect(new Set((await works()).map((work) => work.invNo)).size).toBe(4);
  }, 120000);

  it('gives an untitled shot its own number when another photo sits at its planned place', async () => {
    for (const index of cardIds.keys()) untitle(index);
    const { planId, plan } = await planFourFiles();
    const [first, second] = plan.operations;
    const reportPath = path.join(sessionDir, IMPORT_REPORT_FILE);
    const realRename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === reportPath) throw new Error('injected crash before the report');
      return realRename(from, to);
    });
    await expect(commitImport(importsRoot, id, planId)).rejects.toThrow(/injected crash/);
    spy.mockRestore();
    fs.copyFileSync(second.targetPath, first.targetPath);

    const again = await commitImport(importsRoot, id);
    expect(again).toMatchObject({ filesWritten: 1, committedShots: 4, partial: false });
    expect(archived()).toHaveLength(5);
  }, 120000);

  it('refuses before writing anything when the import cannot fit', async () => {
    const { planId } = await planFourFiles();
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsOf(1024));
    await expect(commitImport(importsRoot, id, planId)).rejects.toThrow(
      /Not enough room for this import: insufficient .*disk space.* \(need \d+ bytes, free 1024 bytes\)/,
    );
    expect(archived()).toEqual([]);
    expect(currentReport()).toBeNull();
  }, 120000);

  it('stops as a partial import when the disk fills up between two groups', async () => {
    const { planId } = await planFourFiles();
    vi.spyOn(fs.promises, 'statfs').mockImplementation((async () =>
      statfsOf(archived().length === 0 ? GB : 1024)) as unknown as typeof fs.promises.statfs);
    const result = await commitImport(importsRoot, id, planId, {
      groupLimits: { maxFiles: 2, maxBytes: GB },
    });
    expect(result).toMatchObject({ committedShots: 2, remainingShots: 2, partial: true });
    expect(result.stoppedReason).toMatch(/Not enough room for this import/);

    vi.mocked(fs.promises.statfs).mockRestore();
    expect((await commitImport(importsRoot, id)).partial).toBe(false);
    expect(archived()).toHaveLength(4);
  }, 120000);
});

describe('groupPlanOperations', () => {
  const operation = (cardId: string, invNo: string): IngestOperation => ({
    opId: `${cardId}-op`,
    cardId,
    cardBaseName: cardId,
    action: 'embed_and_copy',
    sourcePath: null,
    targetPath: `/vault/${cardId}.jpg`,
    relativeTargetNfc: `${cardId}.jpg`,
    imageRole: 'master',
    metadata: { assetType: 'artwork', artworks: [{ invNo }] } as unknown as DualLayerMetadata,
  });
  const text: IngestOperation = {
    opId: 'text-op',
    action: 'write_text',
    sourcePath: null,
    targetPath: '/vault/texts/exhibition-text.md',
    relativeTargetNfc: 'texts/exhibition-text.md',
    imageRole: 'other',
    textContent: 'Text',
  };
  const planOf = (operations: IngestOperation[]): IngestPlan => ({
    branch: 'studio',
    inputFolder: '/in',
    targetArchiveRoot: '/vault',
    operations,
    excludedCount: 0,
    missingJpegTargets: [],
    validation: { valid: true, errors: [] },
  });

  it('keeps the shots of one work together and sends texts with the first group', () => {
    const plan = planOf([
      operation('a1', 'A'),
      operation('b1', 'B'),
      operation('a2', 'A'),
      operation('c1', 'C'),
      operation('a3', 'A'),
      text,
    ]);
    const groups = groupPlanOperations(plan, { maxFiles: 2, maxBytes: GB });
    expect(groups.map((group) => group.cardIds)).toEqual([
      ['a1', 'a2', 'a3'],
      ['b1', 'c1'],
    ]);
    expect(groups[0].operations.at(-1)).toBe(text);
    expect(groups.flatMap((group) => group.operations)).toHaveLength(plan.operations.length);
  });

  it('closes a group at the byte limit, and keeps a small plan in one group', () => {
    const plan = planOf([operation('a', 'A'), operation('b', 'B'), operation('c', 'C')]);
    expect(groupPlanOperations(plan)).toHaveLength(1);
    expect(groupPlanOperations(plan, { maxFiles: 50, maxBytes: 1 })).toHaveLength(3);
    expect(groupPlanOperations(planOf([]))).toEqual([]);
  });
});

describe('the space an import needs', () => {
  // A 30 GB delivery, already copied into `edited/`, in groups of 2 GB.
  const groups: CommitGroup[] = Array.from({ length: 15 }, () => ({
    cardIds: [],
    operations: [],
    bytes: 2 * GB,
  }));

  it('is one more copy of the delivery on a single disk', async () => {
    const root = createTempDir('teka-import-space-');
    try {
      const statfs = vi.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsOf(31 * GB));
      await assertSpaceForGroups(groups, path.join(root, 'staging'), root);
      expect(statfs).toHaveBeenCalledTimes(1);
      statfs.mockResolvedValue(statfsOf(30 * GB));
      await expect(
        assertSpaceForGroups(groups, path.join(root, 'staging'), root),
      ).rejects.toThrow(/insufficient disk space on the drive that holds the vault/);
    } finally {
      cleanupTempDir(root);
    }
  });

  it('is one group in the cache when the archive is on another volume', async () => {
    const root = createTempDir('teka-import-space-');
    try {
      const cache = path.join(root, 'cache');
      const vault = path.join(root, 'vault');
      fs.mkdirSync(cache);
      fs.mkdirSync(vault);
      const realStat = fs.statSync;
      vi.spyOn(fs, 'statSync').mockImplementation(((target: fs.PathLike, options?: object) => {
        const stat = realStat(target, options) as fs.Stats | undefined;
        if (stat && String(target).startsWith(vault)) stat.dev = -7;
        return stat;
      }) as typeof fs.statSync);
      let cacheFree = 3 * GB;
      vi.spyOn(fs.promises, 'statfs').mockImplementation((async (target: fs.PathLike) =>
        statfsOf(String(target).startsWith(vault) ? 31 * GB : cacheFree)) as unknown as typeof fs.promises.statfs);
      await assertSpaceForGroups(groups, cache, vault);
      cacheFree = GB;
      await expect(assertSpaceForGroups(groups, cache, vault)).rejects.toThrow(
        /insufficient local cache disk space/,
      );
    } finally {
      cleanupTempDir(root);
    }
  });
});
