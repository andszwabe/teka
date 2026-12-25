import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { readJson, writeJsonAtomic } from '../../src/core/import-session/atomic-json';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Report Rotation',
  credit: '',
  year: '2026',
  venue: 'indica gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Meret Oppenheim Katarzyna Kobro',
};

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function makeDelivery(): Promise<string> {
  const root = makeTempDir('teka-report-delivery-');
  for (let i = 1; i <= 3; i += 1) {
    const filePath = path.join(root, `teka-report-${String(i).padStart(3, '0')}.jpg`);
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

interface Report {
  filesWritten: number;
  [key: string]: unknown;
}

function readReport(filePath: string): Report {
  const report = readJson<Report>(filePath);
  if (!report) throw new Error(`The report at ${filePath} does not exist`);
  return report;
}

/**
 * Simulate the torn write the rotation exists for: the report landed, the terminal stage move
 * never did. The record is written back at "commit" exactly as the interrupted commit left it.
 */
function rewindToCommit(sessionDir: string): void {
  const recordPath = path.join(sessionDir, 'session.json');
  const record = readJson<SessionRecord>(recordPath);
  if (!record) throw new Error(`The session record at ${recordPath} does not exist`);
  record.stage = 'commit';
  // A crash between the report and the mark: no shot carries `committedAt` yet, so the resume
  // re-plans idempotent cards and writes a fresh report (rotating the earlier one aside).
  for (const shot of Object.values(record.shots)) delete shot.committedAt;
  writeJsonAtomic(recordPath, record);
}

/** A crash after every shot was marked, before the stage moved: the finalize-only state. */
function rewindToCommitAfterMark(sessionDir: string): void {
  const recordPath = path.join(sessionDir, 'session.json');
  const record = readJson<SessionRecord>(recordPath);
  if (!record) throw new Error(`The session record at ${recordPath} does not exist`);
  record.stage = 'commit';
  for (const shot of Object.values(record.shots)) {
    if (!shot.committedAt) shot.committedAt = new Date().toISOString();
  }
  writeJsonAtomic(recordPath, record);
}

describe('the import report is never silently overwritten', () => {
  it(
    'rotates an earlier report to previous-NN on resume and keeps a true no-op from rotating',
    async () => {
      const deliveryRoot = await makeDelivery();
      const vault = makeTempDir('teka-report-vault-');
      const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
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
        // A real title makes the artwork folder name deterministic, so the resumed plan resolves
        // the same target instead of allocating a fresh `untitled-…-NN` folder for the same shot.
        describeShot(importsRoot, id, card.cardId, { workTitle: `Report Rotation ${index + 1}` });
      }
      setStage(importsRoot, id, 'describe');

      // First commit: a real report on disk, then the terminal stage.
      const first = await commitImport(importsRoot, id);
      expect(typeof first.filesWritten).toBe('number');
      expect(first.filesWritten).toBeGreaterThan(0);
      const firstCount = first.filesWritten;
      const firstReport = readReport(first.reportPath);
      expect(firstReport.filesWritten).toBe(firstCount);
      expect(getSession(importsRoot, id).stage).toBe('committed');

      // Crash between the report write and the stage move.
      rewindToCommit(sessionDir);

      // Resume: the execution is a no-op, but the earlier report must survive.
      const second = await commitImport(importsRoot, id);
      expect(second.filesWritten).toBe(0);
      const secondReport = readReport(path.join(sessionDir, 'import-report.json'));
      expect(secondReport.filesWritten).toBe(0);

      const previous01Path = path.join(sessionDir, 'import-report.previous-01.json');
      expect(fs.existsSync(previous01Path)).toBe(true);
      expect(readReport(previous01Path)).toEqual(firstReport);
      expect(getSession(importsRoot, id).stage).toBe('committed');

      // A second interruption rotates the second report; the first one is still there.
      rewindToCommit(sessionDir);
      const third = await commitImport(importsRoot, id);
      expect(third.filesWritten).toBe(0);

      const previous02Path = path.join(sessionDir, 'import-report.previous-02.json');
      expect(fs.existsSync(previous02Path)).toBe(true);
      expect(readReport(previous02Path)).toEqual(secondReport);
      expect(readReport(previous02Path).filesWritten).toBe(0);
      expect(readReport(previous01Path).filesWritten).toBe(firstCount);
      expect(getSession(importsRoot, id).stage).toBe('committed');

      // A crash after the mark, before the stage move: the finalize-only shortcut keeps the
      // second report where it is — nothing is rewritten and nothing rotates again.
      rewindToCommitAfterMark(sessionDir);
      const afterMark = await commitImport(importsRoot, id);
      expect(afterMark.filesWritten).toBe(0);
      expect(readReport(path.join(sessionDir, 'import-report.json')).filesWritten).toBe(0);
      expect(fs.existsSync(path.join(sessionDir, 'import-report.previous-03.json'))).toBe(false);
      expect(getSession(importsRoot, id).stage).toBe('committed');

      // A genuine no-op on a committed session returns before any write, so nothing rotates.
      const fourth = await commitImport(importsRoot, id);
      expect(fourth.filesWritten).toBe(0);
      expect(fs.existsSync(path.join(sessionDir, 'import-report.previous-03.json'))).toBe(false);
      expect(readReport(path.join(sessionDir, 'import-report.json')).filesWritten).toBe(0);
    },
    600000,
  );
});
