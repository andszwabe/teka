import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readJson, writeJsonAtomic } from '../../src/core/import-session/atomic-json';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import {
  IMPORT_REPORT_FILE,
  commitImport,
  readReport,
} from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  listSessions,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { ImportRefusalError } from '../../src/core/import-session/types';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Commit Crash Resume',
  credit: '',
  year: '2026',
  venue: 'indica gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Katarzyna Kobro',
};

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function makeDelivery(): Promise<string> {
  const root = makeTempDir('teka-crash-delivery-');
  for (let i = 1; i <= 2; i += 1) {
    const filePath = path.join(root, `teka-crash-${String(i).padStart(3, '0')}.jpg`);
    await sharp({
      create: {
        width: 96 + i,
        height: 64,
        channels: 3,
        background: { r: 30 * i, g: 80, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
  }
  return root;
}

interface SessionFixture {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  id: string;
  cards: Awaited<ReturnType<typeof deriveSessionCards>>;
}

async function setupSession(prefix: string): Promise<SessionFixture> {
  const deliveryRoot = await makeDelivery();
  const vault = makeTempDir(`teka-crash-${prefix}-vault-`);
  const importsRoot = path.join(vault, 'imports');
  const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
  const sessionDir = path.join(importsRoot, record.folderName);
  const id = record.id;

  setStage(importsRoot, id, 'context');
  setStage(importsRoot, id, 'source');
  setSource(importsRoot, id, deliveryRoot, 'folder');
  setStage(importsRoot, id, 'summary');
  await confirmImport(importsRoot, id);
  setStage(importsRoot, id, 'copy');
  setStage(importsRoot, id, 'classify');

  const cards = await deriveSessionCards(importsRoot, id);
  expect(cards.length).toBeGreaterThan(0);
  for (const [index, card] of cards.entries()) {
    decideShot(importsRoot, id, card.cardId, 'artwork');
    describeShot(importsRoot, id, card.cardId, {
      workTitle: `Crash Piece ${prefix} ${index + 1}`,
      shotVariant: 'wall',
    });
  }
  setStage(importsRoot, id, 'describe');

  return { vault, importsRoot, sessionDir, id, cards };
}

function vaultMediaFiles(vault: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, topLevel: boolean): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (topLevel && (entry.name === 'imports' || entry.name === '.teka')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, false);
      else if (entry.isFile()) out.push(full);
    }
  };
  walk(vault, true);
  return out.sort();
}

interface FileSnapshot {
  size: number;
  mtimeMs: number;
  sha256: string;
}

function snapshotFile(filePath: string): FileSnapshot {
  const stat = fs.statSync(filePath);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return { size: stat.size, mtimeMs: stat.mtimeMs, sha256 };
}

function snapshotFiles(files: readonly string[]): Map<string, FileSnapshot> {
  return new Map(files.map((file) => [file, snapshotFile(file)]));
}

function expectFilesUnchanged(
  before: Map<string, FileSnapshot>,
  afterFiles: readonly string[],
): void {
  expect(afterFiles).toEqual([...before.keys()].sort());
  for (const file of afterFiles) {
    const expected = before.get(file);
    const actual = snapshotFile(file);
    expect(actual).toEqual(expected);
  }
}

describe('S5B-08: the commit pass survives a crash at every step', () => {
  it(
    'writeImportReport throws: re-run re-plans idempotently and completes without duplicate media',
    async () => {
      const fx = await setupSession('report-throws');
      const reportPath = path.join(fx.sessionDir, IMPORT_REPORT_FILE);
      const realRename = fs.renameSync;

      const spy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        if (String(newPath) === reportPath) {
          throw new Error('injected writeImportReport crash');
        }
        return realRename(oldPath, newPath);
      });

      await expect(commitImport(fx.importsRoot, fx.id)).rejects.toThrow(
        /injected writeImportReport crash/,
      );
      spy.mockRestore();

      expect(getSession(fx.importsRoot, fx.id).stage).toBe('commit');
      expect(fs.existsSync(reportPath)).toBe(false);
      const afterCrash = getSession(fx.importsRoot, fx.id);
      for (const card of fx.cards) {
        expect(afterCrash.shots[card.cardId]?.committedAt).toBeUndefined();
      }

      const archivedAfterCrash = vaultMediaFiles(fx.vault);
      expect(archivedAfterCrash.length).toBeGreaterThan(0);

      // The re-plan is idempotent: every card is already ingested, zero operations remain.
      const replanned = await planImport(fx.importsRoot, fx.id);
      expect(replanned.summary.willWrite).toBe(0);
      const stored = getPlannedImport(replanned.planId);
      if (!stored) throw new Error('Expected the re-planned import to be stored');
      expect(stored.operations).toEqual([]);
      expect(stored.idempotentCardIds).toHaveLength(fx.cards.length);

      const second = await commitImport(fx.importsRoot, fx.id);
      expect(second.filesWritten).toBe(0);
      expect(second.partial).toBe(false);
      expect(second.remainingShots).toBe(0);
      expect(getSession(fx.importsRoot, fx.id).stage).toBe('committed');

      // No duplicate media files were written into the vault.
      expect(vaultMediaFiles(fx.vault)).toEqual(archivedAfterCrash);
      const report = readReport(reportPath);
      expect(report?.filesWritten).toBe(0);
      expect(report?.resumed).toBe(false);
    },
    600000,
  );

  it(
    'markShotsCommitted throws after the report: resume rotates it and writes resumed: true',
    async () => {
      const fx = await setupSession('mark-throws');
      const sessionPath = path.join(fx.sessionDir, 'session.json');
      const reportPath = path.join(fx.sessionDir, IMPORT_REPORT_FILE);
      const planned = await planImport(fx.importsRoot, fx.id);
      const realRename = fs.renameSync;

      const spy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        if (String(newPath) === sessionPath && fs.existsSync(reportPath)) {
          throw new Error('injected markShotsCommitted crash');
        }
        return realRename(oldPath, newPath);
      });

      await expect(commitImport(fx.importsRoot, fx.id, planned.planId)).rejects.toThrow(
        /injected markShotsCommitted crash/,
      );
      spy.mockRestore();

      expect(getSession(fx.importsRoot, fx.id).stage).toBe('commit');
      expect(fs.existsSync(reportPath)).toBe(true);
      for (const card of fx.cards) {
        expect(getSession(fx.importsRoot, fx.id).shots[card.cardId]?.committedAt).toBeUndefined();
      }
      const firstReportBytes = fs.readFileSync(reportPath);
      const firstReport = readReport(reportPath);
      expect(firstReport?.filesWritten).toBeGreaterThan(0);
      expect(firstReport?.resumed).toBe(false);

      const archivedAfterCrash = vaultMediaFiles(fx.vault);
      const second = await commitImport(fx.importsRoot, fx.id);
      expect(second.filesWritten).toBe(0);
      expect(second.partial).toBe(false);
      expect(getSession(fx.importsRoot, fx.id).stage).toBe('committed');

      const previous01Path = path.join(fx.sessionDir, 'import-report.previous-01.json');
      expect(fs.existsSync(previous01Path)).toBe(true);
      expect(fs.readFileSync(previous01Path).equals(firstReportBytes)).toBe(true);
      expect(readReport(previous01Path)?.resumed).toBe(false);

      const resumedReport = readReport(reportPath);
      expect(resumedReport?.filesWritten).toBe(0);
      expect(resumedReport?.resumed).toBe(true);
      expect(vaultMediaFiles(fx.vault)).toEqual(archivedAfterCrash);
    },
    600000,
  );

  it(
    'crash after the mark but before setStage: finalize-only shortcut touches nothing but the stage',
    async () => {
      const fx = await setupSession('finalize-only');
      const sessionPath = path.join(fx.sessionDir, 'session.json');
      const reportPath = path.join(fx.sessionDir, IMPORT_REPORT_FILE);
      const planned = await planImport(fx.importsRoot, fx.id);
      const realRename = fs.renameSync;

      const spy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        if (String(newPath) === sessionPath) {
          const onDisk = readJson<{
            shots?: Record<string, { committedAt?: string }>;
          }>(sessionPath);
          const allMarked = fx.cards.every(
            (card) => typeof onDisk?.shots?.[card.cardId]?.committedAt === 'string',
          );
          if (allMarked) {
            throw new Error('injected setStage crash');
          }
        }
        return realRename(oldPath, newPath);
      });

      await expect(commitImport(fx.importsRoot, fx.id, planned.planId)).rejects.toThrow(
        /injected setStage crash/,
      );
      spy.mockRestore();

      const afterCrash = getSession(fx.importsRoot, fx.id);
      expect(afterCrash.stage).toBe('commit');
      for (const card of fx.cards) {
        expect(typeof afterCrash.shots[card.cardId]?.committedAt).toBe('string');
      }
      expect(fs.existsSync(reportPath)).toBe(true);

      const reportBefore = snapshotFile(reportPath);
      const mediaBefore = snapshotFiles(vaultMediaFiles(fx.vault));
      const stagingRoot = path.join(createDefaultPlatformAdapter().getCacheBaseDir(), 'staging');
      const stagingWrites: string[] = [];
      const realMkdir = fs.promises.mkdir.bind(fs.promises);
      const mkdirSpy = vi
        .spyOn(fs.promises, 'mkdir')
        .mockImplementation(((dirPath: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
          const target = String(dirPath);
          if (target.startsWith(stagingRoot)) stagingWrites.push(target);
          return realMkdir(dirPath, options);
        }) as typeof fs.promises.mkdir);

      const second = await commitImport(fx.importsRoot, fx.id);
      mkdirSpy.mockRestore();

      expect(second.filesWritten).toBe(0);
      expect(second.partial).toBe(false);
      expect(second.reportPath).toBe(reportPath);
      expect(getSession(fx.importsRoot, fx.id).stage).toBe('committed');
      expect(stagingWrites).toEqual([]);
      expectFilesUnchanged(mediaBefore, vaultMediaFiles(fx.vault));
      expect(snapshotFile(reportPath)).toEqual(reportBefore);
      expect(fs.existsSync(path.join(fx.sessionDir, 'import-report.previous-01.json'))).toBe(false);
    },
    600000,
  );

  it(
    'crash after setStage: re-run is committedNoop and changes nothing',
    async () => {
      const fx = await setupSession('committed-noop');
      const reportPath = path.join(fx.sessionDir, IMPORT_REPORT_FILE);

      const first = await commitImport(fx.importsRoot, fx.id);
      expect(first.filesWritten).toBeGreaterThan(0);
      expect(getSession(fx.importsRoot, fx.id).stage).toBe('committed');

      const reportBefore = snapshotFile(reportPath);
      const mediaBefore = snapshotFiles(vaultMediaFiles(fx.vault));

      const second = await commitImport(fx.importsRoot, fx.id);
      expect(second.filesWritten).toBe(0);
      expect(second.partial).toBe(false);
      expect(getSession(fx.importsRoot, fx.id).stage).toBe('committed');
      expectFilesUnchanged(mediaBefore, vaultMediaFiles(fx.vault));
      expect(snapshotFile(reportPath)).toEqual(reportBefore);
      expect(fs.existsSync(path.join(fx.sessionDir, 'import-report.previous-01.json'))).toBe(false);
    },
    600000,
  );

  it('lists only v2 sessions beside a v1 record and refuses getSession on the v1 one', () => {
    const vault = makeTempDir('teka-crash-v1-vault-');
    const importsRoot = path.join(vault, 'imports');
    const v2 = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
    const v1 = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });

    const v1RecordPath = path.join(importsRoot, v1.folderName, 'session.json');
    const v1Record = readJson<Record<string, unknown>>(v1RecordPath);
    if (!v1Record) throw new Error('Expected the v1 candidate session record');
    writeJsonAtomic(v1RecordPath, { ...v1Record, schemaVersion: 1 });

    let listed: ReturnType<typeof listSessions>;
    expect(() => {
      listed = listSessions(importsRoot);
    }).not.toThrow();
    expect(listed!.map((record) => record.id)).toEqual([v2.id]);

    let caught: unknown;
    try {
      getSession(importsRoot, v1.id);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ImportRefusalError);
    expect((caught as ImportRefusalError).code).toBe('SESSION_UNSUPPORTED_SCHEMA');
  });
});
