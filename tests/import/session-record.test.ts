import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildImportFolderBase } from '../../src/core/import-session/names';
import {
  abandonSession,
  createSession,
  decideShot,
  describeShot,
  getSession,
  listResumable,
  listSessions,
  pickMaster,
  setStage,
} from '../../src/core/import-session/service';
import {
  ImportRefusalError,
  type SessionRecord,
} from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

function context(overrides: Partial<ImportContext> = {}): ImportContext {
  return {
    captureType: 'studio',
    photographer: 'Anna Nowak',
    eventName: '',
    credit: '',
    year: '2026',
    venue: '',
    city: '',
    country: '',
    curator: '',
    untitledWord: 'untitled',
    withArtists: [],
    ...overrides,
  };
}

function refusal(run: () => unknown): ImportRefusalError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportRefusalError) return error;
    throw error;
  }
  throw new Error('expected an ImportRefusalError, but nothing was thrown');
}

describe('Import session records', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeVault(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-import-session-'));
    tmpDirs.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    return vault;
  }

  function sessionDir(vault: string, record: SessionRecord): string {
    return path.join(vault, 'imports', record.folderName);
  }

  function patchRecord(
    vault: string,
    record: SessionRecord,
    patch: Partial<SessionRecord>,
  ): void {
    const filePath = path.join(sessionDir(vault, record), 'session.json');
    const current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as SessionRecord;
    fs.writeFileSync(filePath, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`, 'utf8');
  }

  it('creates exactly import.json and session.json in the folder, at stage type', () => {
    const vault = makeVault();
    const record = createSession({
      vault,
      branch: 'studio',
      context: context(),
      dateIso: DATE,
    });

    const dir = sessionDir(vault, record);
    expect(fs.readdirSync(dir).sort()).toEqual(['import.json', 'session.json']);
    expect(fs.readdirSync(dir).some((name) => name.includes('.tmp'))).toBe(false);

    expect(record.id.startsWith('ses_')).toBe(true);
    expect(record.stage).toBe('type');
    expect(record.createdAt).toBeTruthy();
    expect(record.updatedAt).toBe(record.createdAt);
    expect(record.shots).toEqual({});
    expect(record.splits).toEqual([]);
    expect(record.joins).toEqual([]);
    expect(record.rawsDecision).toBeNull();

    const onDisk = JSON.parse(
      fs.readFileSync(path.join(dir, 'session.json'), 'utf8'),
    ) as SessionRecord;
    expect(onDisk).toEqual(record);

    const contextOnDisk = JSON.parse(
      fs.readFileSync(path.join(dir, 'import.json'), 'utf8'),
    ) as { captureType: string; schema: number };
    expect(contextOnDisk.schema).toBe(1);
    expect(contextOnDisk.captureType).toBe('studio');
  });

  it('committing the context leaves exactly the two records and no copy folders', () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');
    const created = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });
    const atContext = setStage(importsRoot, created.id, 'context');

    const dir = sessionDir(vault, created);
    expect(fs.readdirSync(dir).sort()).toEqual(['import.json', 'session.json']);
    expect(fs.existsSync(path.join(dir, 'raw'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'edited'))).toBe(false);

    expect(atContext.stage).toBe('context');
    expect(atContext.sourcePath).toBeNull();
    expect(atContext.sourceKind).toBeNull();

    const onDisk = JSON.parse(
      fs.readFileSync(path.join(dir, 'session.json'), 'utf8'),
    ) as SessionRecord;
    expect(onDisk.stage).toBe('context');
    expect(onDisk.sourcePath).toBeNull();
  });

  it('does not reuse an event folder when a second import is made the same day', () => {
    const vault = makeVault();
    const eventContext = context({
      captureType: 'exhibition',
      venue: 'Galeria Repassage',
      eventName: 'Open Field',
    });
    const first = createSession({ vault, branch: 'event', context: eventContext, dateIso: DATE });
    const second = createSession({ vault, branch: 'event', context: eventContext, dateIso: DATE });

    expect(second.folderName).toBe(`${first.folderName}_02`);
    expect(fs.existsSync(path.join(sessionDir(vault, first), 'import.json'))).toBe(true);
    expect(fs.existsSync(path.join(sessionDir(vault, second), 'import.json'))).toBe(true);
    expect(fs.existsSync(path.join(sessionDir(vault, first), 'session.json'))).toBe(true);
    expect(fs.existsSync(path.join(sessionDir(vault, second), 'session.json'))).toBe(true);
  });

  it('uses the typed studio name as the folder base, with _02 on collision', () => {
    const vault = makeVault();
    const first = createSession({
      vault,
      branch: 'studio',
      context: context(),
      dateIso: DATE,
      studioName: 'Katarzyna December Shoot',
    });
    const second = createSession({
      vault,
      branch: 'studio',
      context: context(),
      dateIso: DATE,
      studioName: 'Katarzyna December Shoot',
    });
    const fallback = createSession({
      vault,
      branch: 'studio',
      context: context(),
      dateIso: DATE,
      studioName: '',
    });

    expect(first.folderName).toBe('katarzyna-december-shoot');
    expect(second.folderName).toBe('katarzyna-december-shoot_02');
    expect(fs.existsSync(path.join(sessionDir(vault, first), 'import.json'))).toBe(true);
    expect(fs.existsSync(path.join(sessionDir(vault, second), 'session.json'))).toBe(true);
    // Empty/whitespace keeps the prefill shape.
    expect(fallback.folderName).toBe('studio-2026-05-04-01');
  });

  it('numbers two studio sessions on the same day 01 and 02', () => {
    const vault = makeVault();
    const first = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });
    const second = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });

    expect(first.folderName).toBe('studio-2026-05-04-01');
    expect(second.folderName).toBe('studio-2026-05-04-02');
  });

  it('names event sessions from the context and adds _02 on collision', () => {
    const vault = makeVault();
    const eventContext = context({
      captureType: 'exhibition',
      venue: 'Galerie Nord',
      eventName: 'Spring Show',
    });
    const expected = buildImportFolderBase(eventContext, DATE);

    const first = createSession({
      vault,
      branch: 'event',
      context: eventContext,
      dateIso: DATE,
    });
    const second = createSession({
      vault,
      branch: 'event',
      context: eventContext,
      dateIso: DATE,
    });

    expect(first.folderName).toBe(expected);
    expect(second.folderName).toBe(`${expected}_02`);

    const contextOnDisk = JSON.parse(
      fs.readFileSync(path.join(sessionDir(vault, first), 'import.json'), 'utf8'),
    ) as { captureType: string };
    expect(contextOnDisk.captureType).toBe('exhibition');
  });

  it('reports a corrupt session.json without touching the file', () => {
    const vault = makeVault();
    const record = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });
    const filePath = path.join(sessionDir(vault, record), 'session.json');

    const garbage = Buffer.from('this is not json {{{', 'utf8');
    fs.writeFileSync(filePath, garbage);

    const error = refusal(() => getSession(path.join(vault, 'imports'), record.id));
    expect(error.code).toBe('SESSION_RECORD_CORRUPT');
    expect(error.message).not.toBe('');

    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath).equals(garbage)).toBe(true);
  });

  it('refuses schemaVersion 1 and keeps it out of listResumable', () => {
    const vault = makeVault();
    const record = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });
    patchRecord(vault, record, { schemaVersion: 1 as unknown as 2 });

    const importsRoot = path.join(vault, 'imports');
    const error = refusal(() => getSession(importsRoot, record.id));
    expect(error.code).toBe('SESSION_UNSUPPORTED_SCHEMA');
    expect(listResumable(importsRoot)).toEqual([]);
  });

  it('advances updatedAt strictly on every mutation', () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');
    const created = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });

    const stamps = [created.updatedAt];
    stamps.push(setStage(importsRoot, created.id, 'context').updatedAt);
    stamps.push(decideShot(importsRoot, created.id, 'card-1', 'artwork').updatedAt);
    stamps.push(pickMaster(importsRoot, created.id, 'card-1', '/raw/card-1.arw').updatedAt);
    stamps.push(
      describeShot(importsRoot, created.id, 'card-1', { title: 'Untitled' }).updatedAt,
    );
    stamps.push(abandonSession(importsRoot, created.id).updatedAt);

    for (let index = 1; index < stamps.length; index += 1) {
      expect(Date.parse(stamps[index])).toBeGreaterThan(Date.parse(stamps[index - 1]));
    }
  });

  it('orders listResumable newest first and excludes committed and abandoned', () => {
    const vault = makeVault();
    const importsRoot = path.join(vault, 'imports');
    const records = [1, 2, 3, 4, 5].map(() =>
      createSession({ vault, branch: 'studio', context: context(), dateIso: DATE }),
    );
    const [oldest, committed, abandoned, awaiting, middle] = records;

    patchRecord(vault, committed, { stage: 'committed' });
    abandonSession(importsRoot, abandoned.id);
    patchRecord(vault, awaiting, { stage: 'awaiting-edits' });

    patchRecord(vault, oldest, { updatedAt: '2026-01-01T00:00:00.000Z' });
    patchRecord(vault, middle, { updatedAt: '2026-01-02T00:00:00.000Z' });
    patchRecord(vault, awaiting, { updatedAt: '2026-01-03T00:00:00.000Z' });
    patchRecord(vault, committed, { updatedAt: '2026-01-04T00:00:00.000Z' });
    patchRecord(vault, abandoned, { updatedAt: '2026-01-05T00:00:00.000Z' });

    expect(listResumable(importsRoot).map((record) => record.id)).toEqual([
      awaiting.id,
      middle.id,
      oldest.id,
    ]);
    expect(listSessions(importsRoot).map((record) => record.id)).toEqual([
      abandoned.id,
      committed.id,
      awaiting.id,
      middle.id,
      oldest.id,
    ]);
  });
});
