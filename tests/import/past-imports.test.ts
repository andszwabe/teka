import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runImportCommand } from '../../src/core/import-session/commands';
import { IMPORT_REPORT_FILE } from '../../src/core/import-session/commit';
import { listPastImports } from '../../src/core/import-session/past-imports';
import { createSession } from '../../src/core/import-session/service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { emptyImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('past imports, read from the reports in imports/', () => {
  let root: string;
  let vault: string;
  let importsRoot: string;

  beforeEach(() => {
    root = createTempDir('teka-past-imports-');
    vault = path.join(root, 'vault');
    importsRoot = path.join(vault, 'imports');
    fs.mkdirSync(vault, { recursive: true });
  });

  afterEach(() => cleanupTempDir(root));

  function makeSession(studioName: string): { id: string; dir: string; folderName: string } {
    const record = createSession({
      vault,
      branch: 'studio',
      context: emptyImportContext(),
      studioName,
    });
    return {
      id: record.id,
      dir: path.join(importsRoot, record.folderName),
      folderName: record.folderName,
    };
  }

  function writeReport(dir: string, fileName: string, report: object): void {
    fs.writeFileSync(path.join(dir, fileName), JSON.stringify({ schema: 1, ...report }));
  }

  it('lists sessions with a report, latest import first, and leaves unfinished ones out', async () => {
    const older = makeSession('older');
    const newer = makeSession('newer');
    makeSession('never committed');
    writeReport(older.dir, IMPORT_REPORT_FILE, {
      generatedAt: '2026-01-02T10:00:00.000Z',
      filesWritten: 2,
      committedShots: 1,
      warnings: ['No year on one work.'],
    });
    writeReport(newer.dir, IMPORT_REPORT_FILE, {
      generatedAt: '2026-03-04T10:00:00.000Z',
      filesWritten: 5,
      committedShots: 3,
    });

    const list = await listPastImports(importsRoot);
    expect(list.map((entry) => entry.folderName)).toEqual([newer.folderName, older.folderName]);
    expect(list[1].reports[0]).toMatchObject({
      filesWritten: 2,
      committedShots: 1,
      partial: false,
      failedCards: [],
      warnings: ['No year on one work.'],
    });
  });

  it('shows a partial import with its reason, its failures and every earlier pass', async () => {
    const session = makeSession('partial');
    const recordPath = path.join(session.dir, 'session.json');
    const record = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as object;
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        ...record,
        shots: {
          a: { decision: 'artwork', committedAt: '2026-01-02T10:00:00.000Z' },
          b: { decision: 'artwork' },
        },
      }),
    );
    writeReport(session.dir, 'import-report.previous-01.json', {
      generatedAt: '2026-01-02T10:00:00.000Z',
      filesWritten: 2,
    });
    const failed = { cardId: 'b', baseName: 'shot-b', reason: 'The disk is full.' };
    writeReport(session.dir, IMPORT_REPORT_FILE, {
      generatedAt: '2026-01-03T10:00:00.000Z',
      filesWritten: 0,
      remainingShots: 1,
      partial: true,
      stoppedReason: 'The disk is full.',
      failedCards: [failed],
    });

    const [entry] = await listPastImports(importsRoot);
    expect(entry.archivedShots).toBe(1);
    expect(entry.reports.map((report) => report.fileName)).toEqual([
      IMPORT_REPORT_FILE,
      'import-report.previous-01.json',
    ]);
    expect(entry.reports[0]).toMatchObject({
      partial: true,
      remainingShots: 1,
      stoppedReason: 'The disk is full.',
      failedCards: [failed],
    });
  });

  it('names a damaged or cloud-only report instead of dropping it, and does not read the latter', async () => {
    const session = makeSession('unreadable');
    fs.writeFileSync(path.join(session.dir, 'import-report.previous-01.json'), '{ "schema": 1, ');
    const evicted = path.join(session.dir, IMPORT_REPORT_FILE);
    writeReport(session.dir, IMPORT_REPORT_FILE, { filesWritten: 9 });

    const platform = createDefaultPlatformAdapter();
    const realStat = platform.statEntry.bind(platform);
    vi.spyOn(platform, 'statEntry').mockImplementation(async (fsPath) => {
      const stat = await realStat(fsPath);
      return fsPath === evicted ? { ...stat, isDataless: true } : stat;
    });

    const [entry] = await listPastImports(importsRoot, platform);
    expect(entry.reports).toEqual([]);
    expect(entry.unreadableReports).toEqual([
      IMPORT_REPORT_FILE,
      'import-report.previous-01.json',
    ].sort());
  });

  it('ignores a folder left by the first-generation import', async () => {
    const dir = path.join(importsRoot, '26-01-02_old');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ schema: 1, id: 'old' }));
    writeReport(dir, IMPORT_REPORT_FILE, { sessionId: 'old' });
    expect(await listPastImports(importsRoot)).toEqual([]);
  });

  it('is available without the window', async () => {
    const session = makeSession('headless');
    writeReport(session.dir, IMPORT_REPORT_FILE, { filesWritten: 1 });
    expect(await runImportCommand('listPast', { importsRoot })).toMatchObject({
      ok: true,
      data: [{ id: session.id, reports: [{ filesWritten: 1 }] }],
    });
  });
});
