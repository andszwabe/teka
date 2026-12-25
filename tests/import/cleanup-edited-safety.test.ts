import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { cleanupEditedCopies, commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setRawsDecision,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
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

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function writeSyntheticJpeg(
  filePath: string,
  width: number,
  height: number,
  background: { r: number; g: number; b: number },
): Promise<void> {
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background,
    },
  })
    .jpeg({ quality: 85 })
    .toFile(filePath);
}

function writeSyntheticRaw(filePath: string): void {
  fs.writeFileSync(filePath, crypto.randomBytes(2048));
}

interface TestSession {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  editedDir: string;
  rawDir: string;
  record: SessionRecord;
}

function makeSession(): TestSession {
  const vault = makeTempDir('teka-cleanup-vault-');
  const record = createSession({
    vault,
    branch: 'studio',
    context: CONTEXT,
    dateIso: DATE,
  });
  const importsRoot = path.join(vault, 'imports');
  const sessionDir = path.join(importsRoot, record.folderName);
  return {
    vault,
    importsRoot,
    sessionDir,
    editedDir: path.join(sessionDir, 'edited'),
    rawDir: path.join(sessionDir, 'raw'),
    record,
  };
}

describe('cleanupEditedCopies safety (P-14)', () => {
  it(
    'edit-first: deletes only confirmed-archived exports and keeps rejected and extra files',
    async () => {
      const deliveryDir = makeTempDir('teka-cleanup-delivery-ef-');
      writeSyntheticRaw(path.join(deliveryDir, 'shot-001.cr3'));
      writeSyntheticRaw(path.join(deliveryDir, 'shot-002.cr3'));

      const session = makeSession();
      const { importsRoot, editedDir } = session;
      const id = session.record.id;

      setRawsDecision(importsRoot, id, 'edit-first');
      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setStage(importsRoot, id, 'raws');
      setStage(importsRoot, id, 'summary');
      setSource(importsRoot, id, deliveryDir, 'folder');

      const firstCopy = await confirmImport(importsRoot, id);
      expect(firstCopy.rawsAwaitingEdits).toBe(true);
      expect(fs.readdirSync(session.rawDir).sort()).toEqual(['shot-001.cr3', 'shot-002.cr3']);
      expect(fs.readdirSync(editedDir)).toEqual([]);

      setStage(importsRoot, id, 'copy');
      setStage(importsRoot, id, 'awaiting-edits');
      setStage(importsRoot, id, 'source');
      setStage(importsRoot, id, 'summary');

      await writeSyntheticJpeg(path.join(editedDir, 'shot-001.jpg'), 96, 64, {
        r: 20,
        g: 90,
        b: 180,
      });
      await writeSyntheticJpeg(path.join(editedDir, 'shot-002.jpg'), 112, 72, {
        r: 190,
        g: 60,
        b: 40,
      });
      fs.writeFileSync(path.join(editedDir, 'notes-unarchived.txt'), 'artist notes', 'utf8');

      const resumedCopy = await confirmImport(importsRoot, id);
      expect(resumedCopy.rawsAwaitingEdits).toBe(false);
      expect(fs.existsSync(path.join(editedDir, 'notes-unarchived.txt'))).toBe(true);

      setStage(importsRoot, id, 'copy');
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      const card1 = cards.find((card) =>
        card.files.some((file) => file.fileNameNfc === 'shot-001.jpg'),
      );
      const card2 = cards.find((card) =>
        card.files.some((file) => file.fileNameNfc === 'shot-002.jpg'),
      );
      if (!card1 || !card2) {
        throw new Error('Expected cards for shot-001.jpg and shot-002.jpg');
      }

      decideShot(importsRoot, id, card1.cardId, 'artwork');
      describeShot(importsRoot, id, card1.cardId, { workTitle: 'First Piece' });
      decideShot(importsRoot, id, card2.cardId, 'reject');
      setStage(importsRoot, id, 'describe');

      const plan = await planImport(importsRoot, id);
      await commitImport(importsRoot, id, plan.planId);

      expect(getSession(importsRoot, id).stage).toBe('committed');

      const firstCleanup = await cleanupEditedCopies(importsRoot, id);
      expect(firstCleanup).toEqual({
        deletedCount: 1,
        keptFiles: ['notes-unarchived.txt', 'shot-002.jpg'],
      });
      expect(fs.existsSync(path.join(editedDir, 'shot-001.jpg'))).toBe(false);
      expect(fs.existsSync(path.join(editedDir, 'shot-002.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(editedDir, 'notes-unarchived.txt'))).toBe(true);

      const secondCleanup = await cleanupEditedCopies(importsRoot, id);
      expect(secondCleanup).toEqual({
        deletedCount: 0,
        keptFiles: ['notes-unarchived.txt', 'shot-002.jpg'],
      });
    },
    600000,
  );

  it(
    'pre-edited: keeps modified archived files and extra manual files while deleting unmodified TEKA copies',
    async () => {
      const deliveryDir = makeTempDir('teka-cleanup-delivery-pe-');
      await writeSyntheticJpeg(path.join(deliveryDir, 'work-a.jpg'), 100, 80, {
        r: 40,
        g: 150,
        b: 70,
      });
      await writeSyntheticJpeg(path.join(deliveryDir, 'work-b.jpg'), 120, 90, {
        r: 200,
        g: 120,
        b: 30,
      });

      const session = makeSession();
      const { importsRoot, editedDir } = session;
      const id = session.record.id;

      setSource(importsRoot, id, deliveryDir, 'folder');
      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setStage(importsRoot, id, 'summary');

      const copied = await confirmImport(importsRoot, id);
      expect(copied.rawsAwaitingEdits).toBe(false);
      const afterCopy = getSession(importsRoot, id);
      expect(Object.keys(afterCopy.placedEditedHashes ?? {}).sort()).toEqual([
        'work-a.jpg',
        'work-b.jpg',
      ]);

      setStage(importsRoot, id, 'copy');
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      const cardA = cards.find((card) =>
        card.files.some((file) => file.fileNameNfc === 'work-a.jpg'),
      );
      const cardB = cards.find((card) =>
        card.files.some((file) => file.fileNameNfc === 'work-b.jpg'),
      );
      if (!cardA || !cardB) {
        throw new Error('Expected cards for work-a.jpg and work-b.jpg');
      }

      decideShot(importsRoot, id, cardA.cardId, 'artwork');
      describeShot(importsRoot, id, cardA.cardId, { workTitle: 'Work A' });
      decideShot(importsRoot, id, cardB.cardId, 'reject');
      setStage(importsRoot, id, 'describe');

      fs.writeFileSync(path.join(editedDir, 'artist-extra.txt'), 'manual file', 'utf8');

      const plan = await planImport(importsRoot, id);
      await commitImport(importsRoot, id, plan.planId);
      expect(getSession(importsRoot, id).stage).toBe('committed');

      // Overwrite work-a.jpg after commit so its SHA-256 differs from placed and archived hashes.
      fs.writeFileSync(path.join(editedDir, 'work-a.jpg'), 'modified-after-commit', 'utf8');

      const cleanup = await cleanupEditedCopies(importsRoot, id);
      expect(cleanup.deletedCount).toBe(1);
      expect(cleanup.keptFiles).toEqual(['artist-extra.txt', 'work-a.jpg']);

      expect(fs.existsSync(path.join(editedDir, 'work-b.jpg'))).toBe(false);
      expect(fs.existsSync(path.join(editedDir, 'work-a.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(editedDir, 'artist-extra.txt'))).toBe(true);
    },
    600000,
  );
});
