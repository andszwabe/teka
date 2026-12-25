import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { confirmImport, type CopyResult } from '../../src/core/import-session/copy';
import { createSession, setSource } from '../../src/core/import-session/service';
import { ImportRefusalError, type SessionRecord } from '../../src/core/import-session/types';
import type { ImportContext } from '../../src/shared/import-context';
import { createShotSeriesDelivery, SERIES_FOLDER } from './synthetic-deliveries';

const DATE = '2026-05-04T10:00:00.000Z';

function context(): ImportContext {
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
  };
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

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const filePath of walkFiles(root)) {
    const stat = fs.statSync(filePath);
    result[path.relative(root, filePath)] = `${stat.size}:${stat.mtimeMs}`;
  }
  return result;
}

function sha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function relativePathOf(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join('/');
}

describe('confirmImport', () => {
  const tmpDirs: string[] = [];
  let seriesRoot = '';

  beforeAll(async () => {
    seriesRoot = await createShotSeriesDelivery();
  }, 120000);

  afterAll(() => {
    if (seriesRoot) fs.rmSync(seriesRoot, { recursive: true, force: true });
  });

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

  function makeSession(): { importsRoot: string; record: SessionRecord } {
    const vault = path.join(makeTempDir('teka-copy-vault-'), 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const record = createSession({ vault, branch: 'studio', context: context(), dateIso: DATE });
    return { importsRoot: path.join(vault, 'imports'), record };
  }

  it(
    'copies all 59 series files into edited/, verifies them, and leaves the source untouched',
    async () => {
      const source = seriesRoot;
      const before = snapshot(source);
      const { importsRoot, record } = makeSession();
      setSource(importsRoot, record.id, source, 'folder');

      const result: CopyResult = await confirmImport(importsRoot, record.id);

      expect(result.copiedCount).toBe(59);
      expect(result.skippedCount).toBe(0);
      expect(result.placed).toHaveLength(59);

      const sourceFiles = walkFiles(source);
      expect(sourceFiles).toHaveLength(59);

      for (const sourceFile of sourceFiles) {
        const relative = relativePathOf(source, sourceFile);
        const placedPath = path.join(result.editedDir, ...relative.split('/'));
        expect(fs.existsSync(placedPath), relative).toBe(true);

        const hash = sha256(sourceFile);
        expect(sha256(placedPath), relative).toBe(hash);
        expect(result.placed.find((placed) => placed.fsPath === placedPath)?.sha256, relative).toBe(
          hash,
        );
      }

      // The delivery's own folder structure survives placement: one wrapper folder, two Drive folders.
      expect(new Set(result.placed.map((placed) => path.posix.dirname(placed.relativePath)))).toEqual(
        new Set([`${SERIES_FOLDER}/drive-download-001`, `${SERIES_FOLDER}/drive-download-002`]),
      );

      expect(walkFiles(result.editedDir)).toHaveLength(59);
      expect(snapshot(source)).toEqual(before);
    },
    240000,
  );

  it(
    'resumes after an aborted copy: the first 20 are skipped, the other 39 copied, nothing duplicated',
    async () => {
      const source = seriesRoot;
      const { importsRoot, record } = makeSession();
      setSource(importsRoot, record.id, source, 'folder');
      const editedDir = path.join(importsRoot, record.folderName, 'edited');

      const abort = new Error('abort after 20');
      await expect(
        confirmImport(importsRoot, record.id, {
          onProgress: (progress) => {
            if (progress.phase === 'verifying' && progress.done === 20) throw abort;
          },
        }),
      ).rejects.toThrow('abort after 20');

      expect(walkFiles(editedDir)).toHaveLength(20);

      const resumed = await confirmImport(importsRoot, record.id);

      expect(resumed.skippedCount).toBe(20);
      expect(resumed.copiedCount).toBe(39);
      expect(walkFiles(editedDir)).toHaveLength(59);
      expect(new Set(walkFiles(editedDir)).size).toBe(59);
      expect(walkFiles(editedDir).some((filePath) => /_\d{2}\./.test(filePath))).toBe(false);
    },
    240000,
  );

  it(
    'refuses a tampered placed file, then completes again once the tamper is removed',
    async () => {
      const source = seriesRoot;
      const { importsRoot, record } = makeSession();
      setSource(importsRoot, record.id, source, 'folder');

      const first = await confirmImport(importsRoot, record.id);
      const target = first.placed[0];
      const sourceFile = path.join(source, ...target.relativePath.split('/'));
      const original = fs.readFileSync(target.fsPath);

      fs.writeFileSync(target.fsPath, Buffer.from('tampered bytes'));

      const error = await confirmImport(importsRoot, record.id).catch((caught) => caught);
      expect(error).toBeInstanceOf(ImportRefusalError);
      expect((error as ImportRefusalError).code).toBe('COPY_VERIFY_FAILED');
      expect((error as ImportRefusalError).message).toContain(target.fsPath);
      expect((error as ImportRefusalError).message).toContain(sourceFile);

      fs.rmSync(target.fsPath);
      const again = await confirmImport(importsRoot, record.id);

      expect(again.copiedCount).toBe(1);
      expect(again.skippedCount).toBe(58);
      expect(walkFiles(again.editedDir)).toHaveLength(59);
      expect(sha256(target.fsPath)).toBe(crypto.createHash('sha256').update(original).digest('hex'));
    },
    240000,
  );

  it('gives the second same-named different-content file in one directory a _02 stem', async () => {
    const source = makeTempDir('teka-copy-collision-');
    const directory = path.join(source, 'same');
    fs.mkdirSync(directory);
    // The two byte spellings of one NFC name: the delivery holds both, the session places both.
    fs.writeFileSync(path.join(directory, 'caf\u00e9.jpg'), Buffer.from('nfc content'));
    fs.writeFileSync(path.join(directory, 'cafe\u0301.jpg'), Buffer.from('nfd content'));
    // macOS APFS is normalization-insensitive: the two spellings collapse to one file on disk.
    if (fs.readdirSync(directory).length < 2) return;

    const { importsRoot, record } = makeSession();
    setSource(importsRoot, record.id, source, 'folder');

    const result = await confirmImport(importsRoot, record.id);
    const placed = walkFiles(result.editedDir);

    expect(result.copiedCount).toBe(2);
    expect(placed.map((filePath) => path.basename(filePath)).sort()).toEqual(
      ['caf\u00e9.jpg', 'caf\u00e9_02.jpg'].sort(),
    );
    expect(placed.map((filePath) => fs.readFileSync(filePath, 'utf8')).sort()).toEqual([
      'nfc content',
      'nfd content',
    ]);
  }, 120000);

  it('keeps both relative paths when the same name lives in different directories', async () => {
    const source = makeTempDir('teka-copy-directories-');
    fs.mkdirSync(path.join(source, 'a'));
    fs.mkdirSync(path.join(source, 'b'));
    fs.writeFileSync(path.join(source, 'a', 'shot.jpg'), Buffer.from('first'));
    fs.writeFileSync(path.join(source, 'b', 'shot.jpg'), Buffer.from('second'));

    const { importsRoot, record } = makeSession();
    setSource(importsRoot, record.id, source, 'folder');

    const result = await confirmImport(importsRoot, record.id);

    expect(result.copiedCount).toBe(2);
    expect(result.placed.map((placed) => placed.relativePath).sort()).toEqual([
      'a/shot.jpg',
      'b/shot.jpg',
    ]);
    expect(fs.readFileSync(path.join(result.editedDir, 'a', 'shot.jpg'), 'utf8')).toBe('first');
    expect(fs.readFileSync(path.join(result.editedDir, 'b', 'shot.jpg'), 'utf8')).toBe('second');
  }, 120000);

  it('places identical bytes once and counts both source entries', async () => {
    const source = makeTempDir('teka-copy-identical-');
    fs.mkdirSync(path.join(source, 'a'));
    fs.mkdirSync(path.join(source, 'b'));
    const bytes = Buffer.from('the very same bytes');
    fs.writeFileSync(path.join(source, 'a', 'shot.jpg'), bytes);
    fs.writeFileSync(path.join(source, 'b', 'shot.jpg'), bytes);

    const { importsRoot, record } = makeSession();
    setSource(importsRoot, record.id, source, 'folder');

    const result = await confirmImport(importsRoot, record.id);

    expect(result.copiedCount).toBe(2);
    expect(result.placed).toHaveLength(1);
    expect(walkFiles(result.editedDir)).toHaveLength(1);
  }, 120000);
});
