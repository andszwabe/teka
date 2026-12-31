import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { CacheDb } from '../../src/core/db/database';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { scanChangedPaths } from '../../src/core/scanner/scanner';
import type { FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

interface Internals {
  db: CacheDb;
  watcher: { stop: () => void };
  internalMutationDepth: number;
  indexGeneration: number;
  changedSinceScan: Map<string, number>;
  checkPass: { take: () => unknown };
  notifyExternalChange: (root: string, changedPaths?: readonly string[] | null) => void;
  scanIntoIndex: (unreadable: string[]) => Promise<unknown>;
  cachePaths: { dbPath: string };
  activeDrain: Promise<void> | null;
  completenessTimer: unknown;
}

describe('path-scoped rescan gives the result of a full scan', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let svc: ArchiveService;
  let inner: Internals;
  let vault: string;
  let caseNo = 0;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-d2-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await svc.close();
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  const at = (...parts: string[]): string => path.join(vault, ...parts);

  async function jpeg(target: string, width: number, shade: number): Promise<void> {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, await makeJpegBuffer(width, width, { r: shade, g: 60, b: 90 }));
  }

  async function open(watch = false): Promise<void> {
    caseNo += 1;
    vault = path.join(tmpRoot, `vault-${caseNo}`);
    await jpeg(at('2026', 'work-a', 'work-a_master.jpg'), 600, 10);
    await jpeg(at('2026', 'work-a', 'work-a_web.jpg'), 300, 20);
    await jpeg(at('2026', 'work-b', 'work-b_master.jpg'), 500, 30);
    await start(watch);
  }

  /** Opens the vault of this case with whatever index it has. */
  async function start(watch = false): Promise<void> {
    svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, `cache-${caseNo}`),
      }),
      engine,
    );
    await svc.openArchive(vault);
    inner = svc as unknown as Internals;
    // Reports are given by hand below; the first scan after watching began is a full one.
    if (!watch) inner.watcher.stop();
    await svc.rescanArchive();
  }

  /** Records a report without starting the background drain. */
  function report(...paths: string[]): void {
    inner.internalMutationDepth += 1;
    inner.notifyExternalChange(vault, paths);
    inner.internalMutationDepth -= 1;
    inner.checkPass.take();
  }

  function index(): unknown {
    const strip = ({ indexedAt: _indexedAt, stackOrder: _order, ...rest }: FileRecord) => rest;
    return {
      files: inner.db
        .getAllFiles()
        .map(strip)
        .sort((a, b) => a.canonicalNfcPath.localeCompare(b.canonicalNfcPath)),
      artworks: inner.db.getAllArtworkRows(),
      events: inner.db.getAllEventRows(),
      stacks: svc.listStacks({}).map((s) => [s.shotKey, s.files.map((f) => f.fileId).sort()]),
    };
  }

  /** What the window shows of each shot: its cover and its position. */
  const shown = (): unknown =>
    svc.listStacks({}).map((s) => [s.shotKey, s.previewFile?.fileId, s.stackOrder]);

  /** Copies the index and the vault's own records; the returned function puts both back. */
  function copyState(): () => Promise<void> {
    const { dbPath } = inner.cachePaths;
    const copy = path.join(tmpRoot, `state-${caseNo}-${Date.now()}`);
    fs.mkdirSync(copy);
    const reader = new Database(dbPath, { readonly: true });
    reader.prepare('VACUUM INTO ?').run(path.join(copy, 'index.sqlite'));
    reader.close();
    fs.cpSync(at('.teka'), path.join(copy, '.teka'), { recursive: true });
    return async () => {
      await svc.close();
      for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
      fs.copyFileSync(path.join(copy, 'index.sqlite'), dbPath);
      fs.rmSync(at('.teka'), { recursive: true });
      fs.cpSync(path.join(copy, '.teka'), at('.teka'), { recursive: true });
    };
  }

  /**
   * Scans the reported paths, checks how it went about it, that a full scan then changes nothing, and that a
   * full scan which starts from the same index gives the same result.
   */
  async function expectAsFullScan(how: 'scoped' | 'full'): Promise<void> {
    const restoreState = copyState();
    const full = vi.spyOn(inner, 'scanIntoIndex');
    await svc.rescanArchive({ changedPathsOnly: true });
    expect(full).toHaveBeenCalledTimes(how === 'full' ? 1 : 0);
    full.mockRestore();
    const after = index();
    const shownAfter = shown();
    await svc.rescanArchive();
    expect(after).toEqual(index());

    await restoreState();
    await start();
    expect(after).toEqual(index());
    expect(shownAfter).toEqual(shown());
  }

  const names = (): string[] =>
    inner.db
      .getAllFiles()
      .map((f) => f.relativeNfcPath)
      .sort();

  it('for an added file and a new folder with files', async () => {
    await open();
    await jpeg(at('2026', 'work-b', 'work-b_web.jpg'), 200, 40);
    await jpeg(at('2027', 'work-c', 'work-c_master', 'work-c_master.jpg'), 400, 50);
    report(at('2026', 'work-b', 'work-b_web.jpg'), at('2027'), at('2027', 'work-c'));
    await expectAsFullScan('scoped');
    expect(names()).toHaveLength(5);
  });

  it('for an edit that changes which file of a shot is the master', async () => {
    await open();
    await jpeg(at('2026', 'work-a', 'work-a_web.jpg'), 900, 60);
    report(at('2026', 'work-a', 'work-a_web.jpg'));
    await expectAsFullScan('scoped');
    const master = inner.db.getAllFiles().find((f) => f.imageRole === 'master' && f.pixelWidth === 900);
    expect(master?.fileNameNfc).toBe('work-a_web.jpg');
  });

  it('for a file replaced under the same name', async () => {
    await open();
    const target = at('2026', 'work-b', 'work-b_master.jpg');
    await jpeg(at('2026', 'work-b', 'download.tmp'), 550, 70);
    fs.renameSync(at('2026', 'work-b', 'download.tmp'), target);
    report(target);
    await expectAsFullScan('scoped');
  });

  it('for duplicates, keeping the artwork link', async () => {
    await open();
    const stack = svc.listStacks({}).find((s) => s.shotKey.includes('work-b'))!;
    await svc.saveStackMetadata(stack.shotKey, {
      assetType: 'artwork',
      shotVariant: null,
      artworks: [
        {
          invNo: generateArtworkInvNo('2026'),
          title: 'Work B',
          creator: 'Marcel Broodthaers',
          year: '2026',
          medium: 'Oil on canvas',
          heightCm: 40,
          widthCm: 30,
          depthCm: null,
          dimensionsRaw: '40 × 30 cm',
          copyright: '© Marcel Broodthaers',
        },
      ],
      eventTitle: null,
      eventKind: null,
      showKind: null,
      venue: null,
      city: null,
      country: null,
      curator: null,
      photographer: 'Marcel Broodthaers',
      credit: 'Photo: Marcel Broodthaers',
      copyright: '© Marcel Broodthaers',
      destinations: ['website'],
      autoGeneratedJpeg: false,
      captionExtra: null,
      documentId: null,
      instanceId: null,
    });
    await svc.rescanArchive();
    const copy = at('2026', 'work-b', 'work-b_master (1).jpg');
    fs.copyFileSync(at('2026', 'work-b', 'work-b_master.jpg'), copy);
    const second = at('2026', 'other', 'other_master.jpg');
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.copyFileSync(at('2026', 'work-b', 'work-b_master.jpg'), second);
    report(copy, at('2026', 'other'));
    await expectAsFullScan('scoped');
    expect(new Set(inner.db.getAllFiles().map((f) => f.fileId)).size).toBe(5);
  });

  it.each([
    ['a renamed file', ['work-b', 'work-b_master.jpg'], ['work-b', 'renamed_master.jpg']],
    ['a renamed folder', ['work-b'], ['work-moved']],
    ['a deleted file', ['work-a', 'work-a_web.jpg'], null],
  ])('for %s, by reading everything', async (_name, from, to) => {
    await open();
    const source = at('2026', ...from);
    if (to) {
      fs.renameSync(source, at('2026', ...to));
      report(source, at('2026', ...to));
    } else {
      fs.unlinkSync(source);
      report(source);
    }
    await expectAsFullScan('full');
  });

  it('for a rename of which only the old name is reported', async () => {
    await open();
    const old = at('2026', 'work-b', 'work-b_master.jpg');
    const fileId = inner.db.getAllFiles().find((f) => f.rawFsPath === old)!.fileId;
    fs.renameSync(old, at('2026', 'work-a', 'moved_master.jpg'));
    report(old);
    await expectAsFullScan('full');
    const moved = inner.db.getAllFiles().find((f) => f.fileNameNfc === 'moved_master.jpg');
    expect(moved?.fileId).toBe(fileId);
  });

  it.skipIf(process.getuid?.() === 0)('for a folder that cannot be read', async () => {
    await open();
    const locked = at('2026', 'work-b');
    fs.chmodSync(locked, 0o000);
    try {
      report(locked);
      await expectAsFullScan('full');
      expect(names()).toContain('2026/work-b/work-b_master.jpg');
      expect(svc.getVaultLinkStatus().state).toBe('ok');
      // While a folder is left out, no report is enough on its own.
      await jpeg(at('2026', 'work-a', 'extra.jpg'), 100, 80);
      report(at('2026', 'work-a', 'extra.jpg'));
      await expectAsFullScan('full');
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it('by reading everything when the report does not name the changes, or names too many', async () => {
    await open();
    await jpeg(at('2026', 'work-b', 'unreported.jpg'), 100, 90);
    inner.internalMutationDepth += 1;
    inner.notifyExternalChange(vault, null);
    inner.internalMutationDepth -= 1;
    inner.checkPass.take();
    await expectAsFullScan('full');
    expect(names()).toContain('2026/work-b/unreported.jpg');

    report(...Array.from({ length: 201 }, (_, i) => at('2026', 'work-a', `gone-${i}.jpg`)));
    await expectAsFullScan('full');
  });

  it('does not index what a full scan leaves out', async () => {
    await open();
    await jpeg(at('imports-2026', 'raw', 'a.jpg'), 100, 100);
    await jpeg(at('2026', '.dropbox.cache', 'b.jpg'), 100, 110);
    fs.symlinkSync(at('2026', 'work-b'), at('2026', 'link'));
    report(
      at('imports-2026', 'raw', 'a.jpg'),
      at('2026', '.dropbox.cache', 'b.jpg'),
      at('2026', 'link', 'work-b_master.jpg'),
    );
    await expectAsFullScan('scoped');
    expect(names()).toHaveLength(3);
  });

  it('finds a name the disk stores decomposed', async () => {
    await open();
    const decomposed = at('2026', 'work-b', 'e\u0301tude.jpg');
    await jpeg(decomposed, 100, 120);
    report(decomposed.normalize('NFC'));
    await expectAsFullScan('scoped');
    expect(names()).toContain('2026/work-b/\u00e9tude.jpg');
  });

  it('keeps the reported paths when a save commits during the scan', async () => {
    await open();
    const added = at('2026', 'work-b', 'late.jpg');
    await jpeg(added, 100, 130);
    report(added);
    const readRawTags = engine.readRawTagsBatch.bind(engine);
    vi.spyOn(engine, 'readRawTagsBatch').mockImplementationOnce(async (files) => {
      inner.indexGeneration += 1;
      return readRawTags(files);
    });
    await svc.rescanArchive({ changedPathsOnly: true });
    expect(names()).not.toContain('2026/work-b/late.jpg');
    expect(inner.changedSinceScan.size).toBe(1);
    inner.checkPass.take();
    await expectAsFullScan('scoped');
    expect(names()).toContain('2026/work-b/late.jpg');
    expect(inner.changedSinceScan.size).toBe(0);
  });

  it('ends quietly when the vault is closed during the scan', async () => {
    await open();
    const added = at('2026', 'work-b', 'late.jpg');
    await jpeg(added, 100, 140);
    report(added);
    let closing: Promise<void> | undefined;
    vi.spyOn(engine, 'readRawTagsBatch').mockImplementationOnce(async () => {
      closing = svc.closeArchive();
      return new Map();
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(svc.rescanArchive({ changedPathsOnly: true })).rejects.toThrow('No vault is open');
    await closing;
  });

  it('lists a folder once for 10,000 paths in it', async () => {
    await open();
    const folder = at('2026', 'many');
    fs.mkdirSync(folder);
    const paths = Array.from({ length: 10_000 }, (_, i) => path.join(folder, `${i}.jpg`));
    for (const file of paths) fs.writeFileSync(file, '');
    const readdir = vi.spyOn(fs.promises, 'readdir');
    const read = await scanChangedPaths(vault, createDefaultPlatformAdapter(), new Set(paths));
    expect(read).toHaveLength(10_000);
    expect(readdir.mock.calls.map(([dir]) => dir)).toEqual([vault, at('2026'), folder]);
  }, 60_000);

  it('reads everything once when 10,000 indexed files are incomplete', async () => {
    await open();
    const added = at('2026', 'work-b', 'added.jpg');
    await jpeg(added, 100, 170);
    report(added);
    const rows = inner.db.getAllFiles();
    const incomplete = Array.from({ length: 10_000 }, (_, i) => ({
      ...rows[0],
      isDataless: true,
      canonicalNfcPath: at('2026', 'work-a', `online-only-${i}.jpg`),
    }));
    vi.spyOn(inner.db, 'getAllFiles').mockReturnValueOnce([...rows, ...incomplete]);
    const full = vi.spyOn(inner, 'scanIntoIndex');
    const readdir = vi.spyOn(fs.promises, 'readdir');
    await svc.rescanArchive({ changedPathsOnly: true });
    expect(full).toHaveBeenCalledTimes(1);
    const listed = readdir.mock.calls.map(([dir]) => String(dir));
    expect(listed.length).toBe(new Set(listed).size);
    expect(names()).toContain('2026/work-b/added.jpg');
  });

  it.each([
    ['renamed', false],
    ['copied and then deleted', true],
  ])('keeps id, cover and order of a folder that was %s when only the new name is reported', async (_how, copied) => {
    await open();
    const stack = svc.listStacks({}).find((s) => s.shotKey.includes('work-a'))!;
    const web = stack.files.find((f) => f.fileNameNfc === 'work-a_web.jpg')!;
    const master = stack.files.find((f) => f.fileNameNfc === 'work-a_master.jpg')!;
    // Not the automatic pick, so that a lost choice shows.
    const chosen = stack.previewFile?.fileId === web.fileId ? master : web;
    svc.setShotCover(stack.shotKey, chosen.fileId);
    await svc.setStackOrder(stack.shotKey, 7);

    const moved = at('2026', 'elsewhere');
    if (copied) {
      fs.cpSync(at('2026', 'work-a'), moved, { recursive: true });
      fs.rmSync(at('2026', 'work-a'), { recursive: true });
    } else {
      fs.renameSync(at('2026', 'work-a'), moved);
    }
    report(moved);
    await expectAsFullScan('full');
    const after = svc.listStacks({}).find((s) => s.shotKey.includes('elsewhere'))!;
    expect(after.files.map((f) => f.fileId).sort()).toEqual([web.fileId, master.fileId].sort());
    expect(after.previewFile?.fileId).toBe(chosen.fileId);
    expect(after.stackOrder).toBe(7);
    expect(names()).toHaveLength(3);
  });

  it('notices a file moved over another one when only the target is reported', async () => {
    await open();
    const target = at('2026', 'work-b', 'work-b_master.jpg');
    fs.renameSync(at('2026', 'work-a', 'work-a_web.jpg'), target);
    report(target);
    await expectAsFullScan('full');
    expect(names()).toHaveLength(2);
  });

  describe('repairs what the watcher did not report', () => {
    const MINUTE = 60_000;
    let changed: ReturnType<typeof vi.fn<() => void>>;
    let full: ReturnType<typeof vi.spyOn>;

    async function openWithFakeTimers(): Promise<void> {
      await open();
      changed = vi.fn<() => void>();
      svc.setExternalChangeListener(changed);
      full = vi.spyOn(inner, 'scanIntoIndex');
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
      });
    }

    /** Waits for the background work itself; no fake time passes. */
    async function idle(): Promise<void> {
      do {
        await inner.activeDrain?.catch(() => undefined);
        await new Promise((resolve) => setImmediate(resolve));
      } while (inner.activeDrain);
    }

    async function reportAndDrain(...paths: string[]): Promise<void> {
      inner.notifyExternalChange(vault, paths);
      await idle();
    }

    async function pass(ms: number): Promise<void> {
      vi.advanceTimersByTime(ms);
      await idle();
    }

    it('30 s after the last report, once', async () => {
      await openWithFakeTimers();
      const reported = at('2026', 'work-b', 'reported.jpg');
      await jpeg(reported, 100, 180);
      await jpeg(at('2026', 'work-b', 'dropped.jpg'), 110, 190);
      await reportAndDrain(reported);
      expect(names()).toContain('2026/work-b/reported.jpg');
      expect(names()).not.toContain('2026/work-b/dropped.jpg');
      expect(changed).toHaveBeenCalledTimes(1);

      await pass(29_000);
      expect(full).not.toHaveBeenCalled();
      await pass(1000);
      expect(full).toHaveBeenCalledTimes(1);
      expect(names()).toContain('2026/work-b/dropped.jpg');
      expect(changed).toHaveBeenCalledTimes(2);

      await pass(10 * MINUTE);
      expect(full).toHaveBeenCalledTimes(1);
    });

    it('without refreshing the window when nothing was missed', async () => {
      await openWithFakeTimers();
      const reported = at('2026', 'work-b', 'reported.jpg');
      await jpeg(reported, 100, 200);
      await reportAndDrain(reported);
      await pass(30_000);
      expect(full).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
    });

    it('after 5 min while reports keep coming', async () => {
      await openWithFakeTimers();
      const busy = at('2026', 'work-a', 'work-a_web.jpg');
      await reportAndDrain(busy);
      for (let elapsed = 0; elapsed < 280_000; elapsed += 20_000) {
        await pass(20_000);
        await reportAndDrain(busy);
      }
      expect(full).not.toHaveBeenCalled();
      await pass(20_000);
      expect(full).toHaveBeenCalledTimes(1);
    });

    it('later, when a save is running at that time', async () => {
      await openWithFakeTimers();
      await reportAndDrain(at('2026', 'work-a', 'work-a_web.jpg'));
      inner.internalMutationDepth += 1;
      await pass(30_000);
      expect(full).not.toHaveBeenCalled();
      inner.internalMutationDepth -= 1;
      await pass(30_000);
      expect(full).toHaveBeenCalledTimes(1);
    });

    it('not after the vault was closed', async () => {
      await openWithFakeTimers();
      await reportAndDrain(at('2026', 'work-a', 'work-a_web.jpg'));
      expect(inner.completenessTimer).not.toBeNull();
      await svc.closeArchive();
      expect(inner.completenessTimer).toBeNull();
      changed.mockClear();
      await pass(10 * MINUTE);
      expect(full).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
    });

    it('and ends quietly when the vault is closed during that scan', async () => {
      await openWithFakeTimers();
      await reportAndDrain(at('2026', 'work-a', 'work-a_web.jpg'));
      changed.mockClear();
      await jpeg(at('2026', 'work-b', 'dropped.jpg'), 110, 210);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let closing: Promise<void> | undefined;
      vi.spyOn(engine, 'readRawTagsBatch').mockImplementationOnce(async () => {
        closing = svc.closeArchive();
        await closing;
        return new Map();
      });
      await pass(30_000);
      expect(closing).toBeDefined();
      expect(errors).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(inner.completenessTimer).toBeNull();

      vi.useRealTimers();
      await start();
      expect(names()).toContain('2026/work-b/dropped.jpg');
    });

    it('and handles a change reported while a scan is running', async () => {
      await openWithFakeTimers();
      const first = at('2026', 'work-b', 'first.jpg');
      const second = at('2026', 'work-b', 'second.jpg');
      await jpeg(first, 100, 220);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const readRawTags = engine.readRawTagsBatch.bind(engine);
      vi.spyOn(engine, 'readRawTagsBatch').mockImplementationOnce(async (files) => {
        await jpeg(second, 110, 230);
        inner.notifyExternalChange(vault, [second]);
        return readRawTags(files);
      });
      await reportAndDrain(first);
      expect(errors.mock.calls).toEqual([]);
      // One per drain at most, and one for the drain that found nothing left to do.
      expect(changed.mock.calls.length).toBeLessThanOrEqual(3);
      expect(names()).toEqual(expect.arrayContaining(['2026/work-b/first.jpg', '2026/work-b/second.jpg']));
      expect(full).not.toHaveBeenCalled();
    });

    it('and keeps the index when it cannot be read, until a scan succeeds', async () => {
      await openWithFakeTimers();
      const added = at('2026', 'work-b', 'added.jpg');
      await jpeg(added, 100, 240);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const damaged = vi.spyOn(inner.db, 'getAllFiles').mockImplementation(() => {
        throw new Error('database disk image is malformed');
      });
      await reportAndDrain(added);
      expect(errors).toHaveBeenCalledTimes(1);
      damaged.mockRestore();
      expect(names()).toHaveLength(3);

      await reportAndDrain(added);
      expect(full).toHaveBeenCalledTimes(2);
      expect(names()).toContain('2026/work-b/added.jpg');
    });
  });

  it('starts over from a damaged index file, keeping covers and order', async () => {
    await open();
    const stack = svc.listStacks({}).find((s) => s.shotKey.includes('work-a'))!;
    const chosen = stack.files.find((f) => f.fileId !== stack.previewFile?.fileId)!;
    svc.setShotCover(stack.shotKey, chosen.fileId);
    await svc.setStackOrder(stack.shotKey, 4);
    const before = index();
    const shownBefore = shown();
    const { dbPath } = inner.cachePaths;
    await svc.close();
    for (const suffix of ['-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    fs.writeFileSync(dbPath, 'this is not an index');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await start();
    expect(index()).toEqual(before);
    expect(shown()).toEqual(shownBefore);

    const added = at('2026', 'work-b', 'added.jpg');
    await jpeg(added, 100, 250);
    report(added);
    await expectAsFullScan('scoped');
  });

  it('updates the index from the reports of the real watcher', async () => {
    await open(true);
    // The first report after watching began reads everything.
    await jpeg(at('2026', 'work-b', 'first.jpg'), 100, 150);
    await vi.waitFor(() => expect(names()).toContain('2026/work-b/first.jpg'), { timeout: 8000 });
    const full = vi.spyOn(inner, 'scanIntoIndex');
    await jpeg(at('2027', 'work-d', 'work-d_master.jpg'), 120, 160);
    await vi.waitFor(() => expect(names()).toContain('2027/work-d/work-d_master.jpg'), {
      timeout: 8000,
    });
    expect(full).not.toHaveBeenCalled();
  }, 30_000);
});
