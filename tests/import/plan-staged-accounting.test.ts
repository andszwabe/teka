import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  getPlannedImport,
  planImport,
  type PlanImportResult,
} from '../../src/core/import-session/plan';
import { createSession, decideShot, setSource, setStage } from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
import { normalizePathNfc } from '../../src/core/naming/unicode';
import {
  IMPORT_EDITED_DIR,
  type ImportContext,
} from '../../src/shared/import-context';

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

function walkFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...walkFiles(fullPath));
    else if (entry.isFile()) found.push(fullPath);
  }
  return found.sort();
}

/** A synthetic delivery of three real JPEGs, so the copy, cards and plan can read them. */
async function makeDelivery(): Promise<string> {
  const root = makeTempDir('teka-account-delivery-');
  for (const [index, seq] of ['001', '002', '003'].entries()) {
    const tick = index + 1;
    await sharp({
      create: {
        width: 96 + tick,
        height: 64,
        channels: 3,
        background: { r: 30 * tick, g: 80, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(path.join(root, `teka-account-${seq}.jpg`));
  }
  return root;
}

interface Session {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  record: SessionRecord;
  deliveryRoot: string;
}

function makeSession(branch: 'studio' | 'event', deliveryRoot: string): Session {
  const vault = makeTempDir('teka-account-vault-');
  const context: ImportContext =
    branch === 'event' ? CONTEXT : { ...CONTEXT, captureType: 'studio' };
  const record = createSession({ vault, branch, context, dateIso: DATE });
  const importsRoot = path.join(vault, 'imports');
  return {
    vault,
    importsRoot,
    sessionDir: path.join(importsRoot, record.folderName),
    record,
    deliveryRoot,
  };
}

function editedDirOf(session: Session): string {
  return path.join(session.sessionDir, IMPORT_EDITED_DIR);
}

/** Copy the delivery into the session, classify it, and decide every shot as an artwork. */
async function stageThroughClassify(session: Session): Promise<void> {
  const { importsRoot, record } = session;
  setStage(importsRoot, record.id, 'context');
  setStage(importsRoot, record.id, 'source');
  setSource(importsRoot, record.id, session.deliveryRoot, 'folder');
  setStage(importsRoot, record.id, 'summary');
  await confirmImport(importsRoot, record.id);
  setStage(importsRoot, record.id, 'copy');
  setStage(importsRoot, record.id, 'classify');

  const cards = await deriveSessionCards(importsRoot, record.id);
  for (const card of cards) decideShot(importsRoot, record.id, card.cardId, 'artwork');
  setStage(importsRoot, record.id, 'describe');
}

/** The artist's manual drop: files placed straight into the session's edited/ folder. */
function dropIntoEdited(session: Session, files: ReadonlyArray<{ name: string; body: string | Buffer }>): void {
  for (const file of files) {
    fs.writeFileSync(path.join(editedDirOf(session), file.name), file.body);
  }
}

function requirePlan(result: PlanImportResult) {
  const plan = getPlannedImport(result.planId);
  if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
  return plan;
}

/**
 * No staged file may be silent: every regular file under edited/ is either on a card or named by
 * an import-level kept line, and every import-level kept line names a real staged file.
 */
async function expectNoSilentStagedFile(
  session: Session,
  result: PlanImportResult,
): Promise<void> {
  const cards = await deriveSessionCards(session.importsRoot, session.record.id);
  const cardPaths = new Set<string>();
  for (const card of cards) {
    for (const file of card.files) cardPaths.add(normalizePathNfc(file.rawFsPath));
  }

  const staged = walkFiles(editedDirOf(session));
  const stagedNames = staged.map((filePath) => path.basename(filePath));
  const keptFiles = result.summary.kept
    .filter((line) => line.shot === 'the import')
    .map((line) => line.file);

  for (const filePath of staged) {
    const accounted =
      cardPaths.has(normalizePathNfc(filePath)) ||
      keptFiles.includes(path.basename(filePath));
    expect(accounted, `${path.basename(filePath)} is silent in the review`).toBe(true);
  }
  for (const name of keptFiles) {
    expect(stagedNames).toContain(name);
  }
}

function keptLineFor(result: PlanImportResult, file: string) {
  return result.summary.kept.find((line) => line.shot === 'the import' && line.file === file);
}

function sourcePathsEndingWith(result: PlanImportResult, suffix: string): string[] {
  return requirePlan(result)
    .operations.filter((operation) => operation.sourcePath?.endsWith(suffix))
    .map((operation) => operation.sourcePath ?? '');
}

describe('staged-file accounting in the review summary', () => {
  it(
    'studio: a dropped text and PDF stay in the import and are named as such',
    async () => {
      const deliveryRoot = await makeDelivery();
      const session = makeSession('studio', deliveryRoot);
      await stageThroughClassify(session);
      dropIntoEdited(session, [
        { name: 'notes.txt', body: 'installation notes for the gallery\n' },
        { name: 'press.pdf', body: Buffer.from('%PDF-1.4 fake press release') },
      ]);

      const result = await planImport(session.importsRoot, session.record.id);

      const notes = keptLineFor(result, 'notes.txt');
      expect(notes).toBeDefined();
      expect(notes?.reason).toMatch(/stays in the import/);
      const press = keptLineFor(result, 'press.pdf');
      expect(press).toBeDefined();
      expect(press?.reason).toMatch(/stays in the import/);

      expect(sourcePathsEndingWith(result, 'notes.txt')).toEqual([]);
      expect(sourcePathsEndingWith(result, 'press.pdf')).toEqual([]);

      // The three rasters are archived by the ladder: no shot-level kept lines at all.
      expect(result.summary.kept.some((line) => line.shot !== 'the import')).toBe(false);
      expect(result.summary.kept.some((line) => line.file.endsWith('.jpg'))).toBe(false);
      expect(result.summary.kept).toHaveLength(2);

      await expectNoSilentStagedFile(session, result);
    },
    240000,
  );

  it(
    'event: the accompanying-texts pass copies text and PDF, and anything else stays',
    async () => {
      const deliveryRoot = await makeDelivery();
      const session = makeSession('event', deliveryRoot);
      await stageThroughClassify(session);
      dropIntoEdited(session, [
        { name: 'notes.txt', body: 'installation notes for the gallery\n' },
        { name: 'press.pdf', body: Buffer.from('%PDF-1.4 fake press release') },
        { name: 'archive.zip', body: crypto.randomBytes(64) },
      ]);

      const result = await planImport(session.importsRoot, session.record.id);
      const plan = requirePlan(result);

      for (const name of ['notes.txt', 'press.pdf']) {
        const copied = plan.operations.filter(
          (operation) =>
            operation.action === 'copy_readonly' &&
            operation.sourcePath?.endsWith(name) === true,
        );
        expect(copied, `${name} should be copied into the event's texts folder`).toHaveLength(1);
        const line = keptLineFor(result, name);
        expect(line).toBeDefined();
        expect(line?.reason).toMatch(/texts/);
      }

      const archiveLine = keptLineFor(result, 'archive.zip');
      expect(archiveLine).toBeDefined();
      expect(archiveLine?.reason).toMatch(/stays in the import/);
      expect(sourcePathsEndingWith(result, 'archive.zip')).toEqual([]);

      expect(result.summary.kept.some((line) => line.shot !== 'the import')).toBe(false);
      expect(result.summary.kept.some((line) => line.file.endsWith('.jpg'))).toBe(false);
      expect(result.summary.kept).toHaveLength(3);

      await expectNoSilentStagedFile(session, result);
    },
    240000,
  );
});
