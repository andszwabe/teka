import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { cleanupEditedCopies, commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
import { ImportRefusalError } from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';
import type { IngestCard } from '../../src/shared/types';
import { createShotSeriesDelivery } from './synthetic-deliveries';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Open Field',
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
let deliveryRoot = '';

beforeAll(async () => {
  deliveryRoot = await createShotSeriesDelivery();
  tmpDirs.push(deliveryRoot);
}, 120000);

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

function snapshotStats(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const file of walkFiles(root)) {
    const stat = fs.statSync(file);
    snapshot[path.relative(root, file)] = `${stat.size}:${stat.mtimeMs}`;
  }
  return snapshot;
}

function snapshotHashes(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const file of walkFiles(root)) {
    snapshot[path.relative(root, file)] = crypto
      .createHash('sha256')
      .update(fs.readFileSync(file))
      .digest('hex');
  }
  return snapshot;
}

interface SeriesSession {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  record: SessionRecord;
  cards: IngestCard[];
}

async function seriesSessionAtDescribe(): Promise<SeriesSession> {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-commit-vault-'));
  tmpDirs.push(vault);
  const record = createSession({
    vault,
    branch: 'event',
    context: CONTEXT,
    dateIso: DATE,
  });
  const importsRoot = path.join(vault, 'imports');

  setStage(importsRoot, record.id, 'context');
  setStage(importsRoot, record.id, 'source');
  setSource(importsRoot, record.id, deliveryRoot, 'folder');
  setStage(importsRoot, record.id, 'summary');
  setStage(importsRoot, record.id, 'copy');
  await confirmImport(importsRoot, record.id);
  setStage(importsRoot, record.id, 'classify');

  const cards = await deriveSessionCards(importsRoot, record.id);
  for (const card of cards) {
    decideShot(importsRoot, record.id, card.cardId, 'artwork');
  }
  setStage(importsRoot, record.id, 'describe');

  return {
    vault,
    importsRoot,
    sessionDir: path.join(importsRoot, record.folderName),
    record: getSession(importsRoot, record.id),
    cards,
  };
}

function archiveFiles(vault: string): string[] {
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

describe('commitImport on a shot series', () => {
  it('writes 56 archive files, a report, then offers cleanup and no-ops on re-commit', async () => {
    const session = await seriesSessionAtDescribe();
    const sourceSnapshot = snapshotStats(deliveryRoot);
    expect(Object.keys(sourceSnapshot)).toHaveLength(59);
    const editedBeforeCommit = snapshotHashes(path.join(session.sessionDir, 'edited'));

    const planned = await planImport(session.importsRoot, session.record.id);
    const plan = getPlannedImport(planned.planId);
    if (!plan) throw new Error('The plan handle did not resolve to a stored plan');

    // The re-edit wins the master slot on card 009 (D-133); the plain Hr is kept in the import.
    const master009 = plan.operations.find(
      (op) => op.imageRole === 'master' && (op.sourcePath ?? '').includes('009 fixed shadow'),
    );
    expect(master009).toBeDefined();
    expect(path.basename(master009?.targetPath ?? '')).toMatch(/_master/);
    expect(
      plan.operations.some(
        (op) =>
          op.imageRole === 'master' &&
          path.basename(op.sourcePath ?? '').startsWith('Hr_') &&
          path.basename(op.sourcePath ?? '').endsWith('_009.jpg'),
      ),
    ).toBe(false);

    // An unknown planId must re-plan; the archive targets are deterministic, so the expected
    // path above is the one the commit writes.
    const result = await commitImport(
      session.importsRoot,
      session.record.id,
      'plan-that-was-never-stored',
    );
    expect(result.filesWritten).toBe(56);
    expect(fs.existsSync(master009?.targetPath ?? '')).toBe(true);

    const archived = archiveFiles(session.vault);
    expect(archived).toHaveLength(56);
    const masterNames = archived.filter((file) => /_master[_ .]/.test(path.basename(file)));
    const webNames = archived.filter((file) => /_web[_ .]/.test(path.basename(file)));
    expect(masterNames).toHaveLength(28);
    expect(webNames).toHaveLength(28);

    expect(fs.existsSync(result.reportPath)).toBe(true);
    const report = JSON.parse(fs.readFileSync(result.reportPath, 'utf8')) as {
      operationCount: number;
      filesWritten: number;
      kept: Array<{ shot: string; file: string; reason: string }>;
      flags: unknown[];
      summary: { willWrite: number };
    };
    expect(report.operationCount).toBe(56);
    expect(report.filesWritten).toBe(56);
    expect(report.summary.willWrite).toBe(56);
    expect(report.kept).toHaveLength(3);
    expect(report.kept.map((line) => line.file).join(' ')).toMatch(/_009\.jpg/);
    expect(report.flags).toEqual([]);

    // The commit reads the session copies; it never rewrites them.
    expect(snapshotHashes(path.join(session.sessionDir, 'edited'))).toEqual(editedBeforeCommit);
    expect(snapshotStats(deliveryRoot)).toEqual(sourceSnapshot);

    // A committed session is terminal: asking again is a no-op, not a second write.
    const stageAfterFirst = getSession(session.importsRoot, session.record.id).stage;
    expect(stageAfterFirst).toBe('committed');
    const again = await commitImport(session.importsRoot, session.record.id, planned.planId);
    expect(again.filesWritten).toBe(0);
    expect(again.reportPath).toBe(result.reportPath);
    expect(getSession(session.importsRoot, session.record.id).stage).toBe('committed');
    expect(archiveFiles(session.vault)).toHaveLength(56);

    // D-134: only the 59 regular files under `edited/` go; `raw/` and the source stay.
    expect((await cleanupEditedCopies(session.importsRoot, session.record.id)).deletedCount).toBe(59);
    expect(walkFiles(path.join(session.sessionDir, 'edited'))).toHaveLength(0);
    const rawDir = path.join(session.sessionDir, 'raw');
    expect(fs.existsSync(rawDir) ? walkFiles(rawDir).length : 0).toBe(0);
    expect(snapshotStats(deliveryRoot)).toEqual(sourceSnapshot);
    expect((await cleanupEditedCopies(session.importsRoot, session.record.id)).deletedCount).toBe(0);
  }, 900000);

  it('keeps the archive-slot collision unreachable: one file per (tier, extension) per card', async () => {
    const session = await seriesSessionAtDescribe();
    let archivableTotal = 0;

    for (const card of session.cards) {
      const archivable = card.files.filter(
        (file) =>
          file.mediaFamily === 'raster' &&
          (file.imageRole === 'master' || file.imageRole === 'web'),
      );
      archivableTotal += archivable.length;
      const slots = archivable.map(
        (file) =>
          `${file.imageRole === 'web' ? 'web' : 'master'}:${file.extension.toLowerCase()}`,
      );
      expect(new Set(slots).size, `card ${card.baseName} has a duplicate tier/extension slot`).toBe(
        slots.length,
      );
    }

    expect(archivableTotal).toBe(56);
  }, 900000);

  it('refuses commit and cleanup before the session reaches review/committed', async () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-commit-early-'));
    tmpDirs.push(vault);
    const record = createSession({
      vault,
      branch: 'event',
      context: CONTEXT,
      dateIso: DATE,
    });
    const importsRoot = path.join(vault, 'imports');
    setSource(importsRoot, record.id, deliveryRoot, 'folder');
    await confirmImport(importsRoot, record.id);
    const cards = await deriveSessionCards(importsRoot, record.id);
    for (const card of cards) {
      decideShot(importsRoot, record.id, card.cardId, 'artwork');
    }

    let commitError: unknown;
    try {
      await commitImport(importsRoot, record.id);
    } catch (error) {
      commitError = error;
    }
    expect(commitError).toBeInstanceOf(ImportRefusalError);
    const commitRefusal = commitError as ImportRefusalError;
    expect(commitRefusal.code).toBe('STAGE_ILLEGAL');
    expect(commitRefusal.message).toContain('"type"');

    let cleanupError: unknown;
    try {
      await cleanupEditedCopies(importsRoot, record.id);
    } catch (error) {
      cleanupError = error;
    }
    expect(cleanupError).toBeInstanceOf(ImportRefusalError);
    const cleanupRefusal = cleanupError as ImportRefusalError;
    expect(cleanupRefusal.code).toBe('STAGE_ILLEGAL');
    expect(cleanupRefusal.message).toContain('"type"');
    expect(getSession(importsRoot, record.id).stage).toBe('type');
  }, 900000);
});
