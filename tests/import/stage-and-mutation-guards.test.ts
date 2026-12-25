import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runImportCommand } from '../../src/core/import-session/commands';
import { cleanupEditedCopies } from '../../src/core/import-session/commit';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  joinShots,
  markShotsCommitted,
  pickMaster,
  setRawsDecision,
  setSource,
  setStage,
  splitShot,
} from '../../src/core/import-session/service';
import {
  ImportRefusalError,
  SESSION_RECORD_FILE,
  type ImportStage,
  type SessionRecord,
} from '../../src/core/import-session/types';
import { normalizePathNfc } from '../../src/core/naming/unicode';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-06-15T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: 'Marcel Broodthaers',
  venue: 'Example Gallery',
  year: '2026',
  untitledWord: 'untitled',
  withArtists: [],
  eventName: '',
  credit: '',
  city: 'Brussels',
  country: 'Belgium',
  curator: '',
};

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): { vault: string; importsRoot: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-stage-guards-'));
  tmpDirs.push(root);
  const vault = path.join(root, 'vault');
  fs.mkdirSync(vault, { recursive: true });
  return { vault, importsRoot: path.join(vault, 'imports') };
}

function createTestSession(): {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  record: SessionRecord;
} {
  const { vault, importsRoot } = makeVault();
  const record = createSession({
    vault,
    branch: 'studio',
    context: CONTEXT,
    dateIso: DATE,
  });
  return {
    vault,
    importsRoot,
    sessionDir: path.join(importsRoot, record.folderName),
    record,
  };
}

function patchSessionRecord(
  sessionDir: string,
  patch: Partial<SessionRecord>,
): SessionRecord {
  const filePath = path.join(sessionDir, SESSION_RECORD_FILE);
  const current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as SessionRecord;
  const next = { ...current, ...patch };
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

function expectStageIllegal(fn: () => unknown): ImportRefusalError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ImportRefusalError);
    const refusal = error as ImportRefusalError;
    expect(refusal.code).toBe('STAGE_ILLEGAL');
    return refusal;
  }
  throw new Error('Expected ImportRefusalError with code STAGE_ILLEGAL');
}

describe('stage and mutation guards (P-39)', () => {
  it('refuses setStage and runImportCommand setStage entering commit or committed', async () => {
    const { importsRoot, sessionDir, record } = createTestSession();
    patchSessionRecord(sessionDir, { stage: 'review' });

    expectStageIllegal(() => setStage(importsRoot, record.id, 'commit'));
    expectStageIllegal(() => setStage(importsRoot, record.id, 'committed'));

    const cmdCommit = await runImportCommand('setStage', {
      importsRoot,
      sessionId: record.id,
      to: 'commit',
    });
    expect(cmdCommit.ok).toBe(false);
    if (!cmdCommit.ok) expect(cmdCommit.code).toBe('STAGE_ILLEGAL');

    const cmdCommitted = await runImportCommand('setStage', {
      importsRoot,
      sessionId: record.id,
      to: 'committed',
    });
    expect(cmdCommitted.ok).toBe(false);
    if (!cmdCommitted.ok) expect(cmdCommitted.code).toBe('STAGE_ILLEGAL');

    patchSessionRecord(sessionDir, { stage: 'commit' });

    expectStageIllegal(() => setStage(importsRoot, record.id, 'commit'));
    expectStageIllegal(() => setStage(importsRoot, record.id, 'committed'));

    const fromCommitToCommit = await runImportCommand('setStage', {
      importsRoot,
      sessionId: record.id,
      to: 'commit',
    });
    expect(fromCommitToCommit.ok).toBe(false);
    if (!fromCommitToCommit.ok) expect(fromCommitToCommit.code).toBe('STAGE_ILLEGAL');

    const fromCommitToCommitted = await runImportCommand('setStage', {
      importsRoot,
      sessionId: record.id,
      to: 'committed',
    });
    expect(fromCommitToCommitted.ok).toBe(false);
    if (!fromCommitToCommitted.ok) expect(fromCommitToCommitted.code).toBe('STAGE_ILLEGAL');
  });

  it('refuses cleanupEditedCopies when stage is committed without import-report.json', async () => {
    const { importsRoot, sessionDir, record } = createTestSession();
    const editedDir = path.join(sessionDir, 'edited');
    fs.mkdirSync(editedDir, { recursive: true });
    const filePath = path.join(editedDir, 'artwork.jpg');
    fs.writeFileSync(filePath, 'do-not-delete', 'utf8');

    patchSessionRecord(sessionDir, {
      stage: 'committed',
      placedEditedHashes: { 'artwork.jpg': 'deadbeef' },
    });

    await expect(cleanupEditedCopies(importsRoot, record.id)).rejects.toMatchObject({
      code: 'STAGE_ILLEGAL',
    });
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('do-not-delete');
  });

  it('refuses setRawsDecision and setSource outside pre-copy stages', () => {
    const forbiddenStages: readonly ImportStage[] = [
      'copy',
      'classify',
      'describe',
      'review',
      'commit',
      'committed',
      'awaiting-edits',
      'abandoned',
    ];
    const { importsRoot, sessionDir, record } = createTestSession();

    for (const stage of forbiddenStages) {
      patchSessionRecord(sessionDir, { stage });
      expectStageIllegal(() => setRawsDecision(importsRoot, record.id, 'pre-edited'));
      expectStageIllegal(() => setSource(importsRoot, record.id, '/some/delivery', 'folder'));
    }
  });

  it('refuses shot mutation verbs during copy, commit, committed, awaiting-edits and abandoned', () => {
    const forbiddenStages: readonly ImportStage[] = [
      'copy',
      'commit',
      'committed',
      'awaiting-edits',
      'abandoned',
    ];
    const { importsRoot, sessionDir, record } = createTestSession();

    for (const stage of forbiddenStages) {
      patchSessionRecord(sessionDir, { stage });
      expectStageIllegal(() => decideShot(importsRoot, record.id, 'card-1', 'artwork'));
      expectStageIllegal(() =>
        splitShot(importsRoot, record.id, {
          baseCardId: 'card-1',
          cardId: 'card-1-split',
          fsPaths: ['/tmp/a.jpg'],
        }),
      );
      expectStageIllegal(() =>
        joinShots(importsRoot, record.id, { fromCardId: 'card-2', intoCardId: 'card-1' }),
      );
      expectStageIllegal(() => pickMaster(importsRoot, record.id, 'card-1', '/tmp/a.jpg'));
      expectStageIllegal(() =>
        describeShot(importsRoot, record.id, 'card-1', { workTitle: 'Untitled' }),
      );
    }
  });

  it('refuses markShotsCommitted when stage is not commit', () => {
    const { importsRoot, sessionDir, record } = createTestSession();

    patchSessionRecord(sessionDir, { stage: 'review' });
    expectStageIllegal(() => markShotsCommitted(importsRoot, record.id, ['card-1']));

    patchSessionRecord(sessionDir, { stage: 'committed' });
    expectStageIllegal(() => markShotsCommitted(importsRoot, record.id, ['card-1']));
  });

  it('resets stage to source and clears decisions when setSource changes sourcePath at summary or raws', () => {
    const { importsRoot, sessionDir, record } = createTestSession();
    const oldDelivery = normalizePathNfc(path.resolve('/old/delivery'));
    const newDelivery = normalizePathNfc(path.resolve('/new/delivery'));

    patchSessionRecord(sessionDir, {
      stage: 'summary',
      sourcePath: oldDelivery,
      sourceKind: 'folder',
      rawsDecision: 'pre-edited',
      shots: {
        'card-1': {
          classification: 'artwork',
          masterPickFsPath: null,
          excludedFsPaths: [],
          describe: { workTitle: 'Piece' },
          updatedAt: DATE,
        },
      },
      splits: [{ baseCardId: 'card-1', cardId: 'card-1b', fsPaths: ['/old/delivery/a.jpg'] }],
      joins: [{ fromCardId: 'card-2', intoCardId: 'card-1' }],
    });

    // Calling setSource with the same sourcePath preserves stage, rawsDecision and shot state.
    const sameResult = setSource(importsRoot, record.id, '/old/delivery', 'folder');
    expect(sameResult.stage).toBe('summary');
    expect(sameResult.sourcePath).toBe(oldDelivery);
    expect(sameResult.rawsDecision).toBe('pre-edited');
    expect(Object.keys(sameResult.shots)).toEqual(['card-1']);
    expect(sameResult.splits).toHaveLength(1);
    expect(sameResult.joins).toHaveLength(1);

    // Calling setSource with a different sourcePath at summary resets to source and clears state.
    const changedFromSummary = setSource(importsRoot, record.id, '/new/delivery', 'folder');
    expect(changedFromSummary.stage).toBe('source');
    expect(changedFromSummary.sourcePath).toBe(newDelivery);
    expect(changedFromSummary.rawsDecision).toBeNull();
    expect(changedFromSummary.shots).toEqual({});
    expect(changedFromSummary.splits).toEqual([]);
    expect(changedFromSummary.joins).toEqual([]);

    // Also verify reset when changing sourcePath while at raws.
    patchSessionRecord(sessionDir, {
      stage: 'raws',
      rawsDecision: 'edit-first',
      shots: {
        'card-2': {
          classification: 'view',
          masterPickFsPath: null,
          excludedFsPaths: [],
          describe: {},
          updatedAt: DATE,
        },
      },
      splits: [{ baseCardId: 'card-2', cardId: 'card-2b', fsPaths: ['/new/delivery/b.jpg'] }],
      joins: [{ fromCardId: 'card-3', intoCardId: 'card-2' }],
    });

    const thirdDelivery = normalizePathNfc(path.resolve('/third/delivery'));
    const changedFromRaws = setSource(importsRoot, record.id, '/third/delivery', 'folder');
    expect(changedFromRaws.stage).toBe('source');
    expect(changedFromRaws.sourcePath).toBe(thirdDelivery);
    expect(changedFromRaws.rawsDecision).toBeNull();
    expect(changedFromRaws.shots).toEqual({});
    expect(changedFromRaws.splits).toEqual([]);
    expect(changedFromRaws.joins).toEqual([]);
    expect(getSession(importsRoot, record.id).stage).toBe('source');
  });
});
