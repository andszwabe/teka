import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanupEditedCopies, IMPORT_REPORT_FILE } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  createSession,
  decideShot,
  getSession,
  getSessionWithContext,
  listSessions,
  setSource,
} from '../../src/core/import-session/service';
import { ImportRefusalError, type SessionRecord } from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: '',
  eventName: '',
  credit: '',
  year: '2026',
  venue: '',
  city: '',
  country: '',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
};

/** S-2: `session.json` syncs with the vault, so the folder it was found in is the truth, not what it says. */
describe('Import session folder containment', () => {
  let root: string;
  let vault: string;
  let importsRoot: string;

  beforeEach(() => {
    root = createTempDir('teka-session-containment-');
    vault = path.join(root, 'vault');
    importsRoot = path.join(vault, 'imports');
    fs.mkdirSync(vault, { recursive: true });
  });

  afterEach(() => cleanupTempDir(root));

  const create = (studioName: string): SessionRecord =>
    createSession({ vault, branch: 'studio', context: CONTEXT, studioName });

  function patch(dir: string, changes: Record<string, unknown>): void {
    const file = path.join(dir, 'session.json');
    const current = JSON.parse(fs.readFileSync(file, 'utf8')) as object;
    fs.writeFileSync(file, JSON.stringify({ ...current, ...changes }));
  }

  function put(file: string): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'image bytes');
    return file;
  }

  async function makeSource(): Promise<string> {
    const source = path.join(root, 'delivery');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'one.jpg'), await makeJpegBuffer(32, 24));
    return source;
  }

  async function refusalCode(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error) {
      if (error instanceof ImportRefusalError) return error.code;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  it('cleans up a renamed session without touching a newer one that reuses its old name', async () => {
    const older = create('studio a');
    const oldDir = path.join(importsRoot, older.folderName);
    const renamedDir = path.join(importsRoot, 'renamed');
    fs.renameSync(oldDir, renamedDir);
    const ownCopy = put(path.join(renamedDir, 'edited', 'own.jpg'));
    const ownHash = crypto.createHash('sha256').update('image bytes').digest('hex');
    // A real committed session has the report and the placed-file hash recorded during staging (P-14 / D-134).
    fs.writeFileSync(path.join(renamedDir, IMPORT_REPORT_FILE), '{}');
    patch(renamedDir, { stage: 'committed', placedEditedHashes: { 'own.jpg': ownHash } });

    const newer = create('studio a');
    expect(newer.folderName).toBe(older.folderName);
    const newerCopy = put(path.join(oldDir, 'edited', 'newer.jpg'));

    expect(await cleanupEditedCopies(importsRoot, older.id)).toEqual({ deletedCount: 1, keptFiles: [] });
    expect(fs.existsSync(ownCopy)).toBe(false);
    expect(fs.existsSync(newerCopy)).toBe(true);
  });

  it('copies into the folder the session lives in after a rename, and updates its label', async () => {
    const session = create('studio a');
    const oldDir = path.join(importsRoot, session.folderName);
    const renamedDir = path.join(importsRoot, 'renamed');
    fs.renameSync(oldDir, renamedDir);
    setSource(importsRoot, session.id, await makeSource(), 'folder');

    const result = await confirmImport(importsRoot, session.id);

    expect(result.sessionDir).toBe(renamedDir);
    expect(fs.existsSync(path.join(renamedDir, 'edited', 'one.jpg'))).toBe(true);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(getSession(importsRoot, session.id).folderName).toBe('renamed');
  });

  it('keeps working in a renamed folder whose real name contains dots', () => {
    const session = create('studio a');
    const dotted = path.join(importsRoot, 'show..final');
    fs.renameSync(path.join(importsRoot, session.folderName), dotted);

    decideShot(importsRoot, session.id, 'card-1', 'artwork');
    expect(getSessionWithContext(importsRoot, session.id).sessionDir).toBe(dotted);
  });

  it.each(['../..', '..', 'a/b', 'a\\b', '/tmp', 7])(
    'quarantines a record whose folderName is %j, and deletes and writes nothing',
    async (folderName) => {
      const session = create('studio a');
      const dir = path.join(importsRoot, session.folderName);
      setSource(importsRoot, session.id, await makeSource(), 'folder');
      patch(dir, { folderName, stage: 'committed' });
      const outside = [
        put(path.join(root, 'edited', 'outside.jpg')),
        put(path.join(vault, 'edited', 'outside.jpg')),
      ];
      const recordBytes = fs.readFileSync(path.join(dir, 'session.json'));

      expect(await refusalCode(() => cleanupEditedCopies(importsRoot, session.id))).toBe(
        'SESSION_RECORD_CORRUPT',
      );
      await expect(confirmImport(importsRoot, session.id)).rejects.toMatchObject({
        code: 'SESSION_RECORD_CORRUPT',
      });

      expect(listSessions(importsRoot)).toEqual([]);
      for (const file of outside) expect(fs.existsSync(file)).toBe(true);
      expect(fs.existsSync(path.join(root, 'raw'))).toBe(false);
      expect(fs.readdirSync(path.join(root, 'edited'))).toEqual(['outside.jpg']);
      expect(fs.readFileSync(path.join(dir, 'session.json')).equals(recordBytes)).toBe(true);
    },
  );

  it('does not clean up or copy through an edited/ that is a link out of the session', async () => {
    const session = create('studio a');
    const dir = path.join(importsRoot, session.folderName);
    setSource(importsRoot, session.id, await makeSource(), 'folder');
    const outside = put(path.join(root, 'elsewhere', 'outside.jpg'));
    fs.symlinkSync(path.dirname(outside), path.join(dir, 'edited'));

    await expect(confirmImport(importsRoot, session.id)).rejects.toBeInstanceOf(ImportRefusalError);
    patch(dir, { stage: 'committed' });
    expect(await refusalCode(() => cleanupEditedCopies(importsRoot, session.id))).toBe(
      'SESSION_RECORD_CORRUPT',
    );
    expect(fs.readdirSync(path.dirname(outside))).toEqual(['outside.jpg']);
  });
});
