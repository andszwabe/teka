import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { cleanupEditedCopies, commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import { probeSource } from '../../src/core/import-session/probe';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { convertUnwritableDeliveryToJpeg } from '../../src/core/ingest/door-conversion';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Maria Gilissen',
  eventName: 'Cloud Import',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

/** The import builds its own adapter, so the flag is injected on the class it is built from. */
const adapterPrototype = Object.getPrototypeOf(createDefaultPlatformAdapter()) as PlatformAdapter;

describe('a cloud-only file is refused before it is read', () => {
  let tmpRoot: string;
  let vault: string;
  let delivery: string;
  let importsRoot: string;
  let sessionDir: string;
  let id: string;
  const cloudOnly = new Set<string>();

  /** Unreadable as well as flagged: a guard that comes too late fails with EACCES, not a refusal. */
  function evict(fsPath: string): void {
    cloudOnly.add(path.resolve(fsPath));
    fs.chmodSync(fsPath, 0o000);
  }

  function download(fsPath: string): void {
    cloudOnly.delete(path.resolve(fsPath));
    fs.chmodSync(fsPath, 0o644);
  }

  function filesBelow(root: string): string[] {
    if (!fs.existsSync(root)) return [];
    return (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
      .sort();
  }

  const archived = (): string[] =>
    filesBelow(vault).filter((rel) => !rel.startsWith('imports') && !rel.startsWith('.teka'));

  const refusal = (name: string) => ({
    code: 'FILE_CLOUD_ONLY',
    message: expect.stringContaining(name),
    nextSteps: [expect.stringMatching(/Google Drive/)],
  });

  beforeEach(async () => {
    tmpRoot = createTempDir('teka-cloud-only-');
    const cacheDir = path.join(tmpRoot, 'cache');
    vi.spyOn(adapterPrototype, 'getCacheBaseDir').mockImplementation(() => cacheDir);
    const realStat = adapterPrototype.statEntry;
    vi.spyOn(adapterPrototype, 'statEntry').mockImplementation(async function (
      this: PlatformAdapter,
      fsPath: string,
    ) {
      const stat = await realStat.call(this, fsPath);
      return cloudOnly.has(path.resolve(fsPath)) ? { ...stat, isDataless: true } : stat;
    });

    vault = path.join(tmpRoot, 'vault');
    delivery = path.join(tmpRoot, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    for (const n of [1, 2]) {
      await sharp({
        create: { width: 96 + n, height: 64, channels: 3, background: { r: 90 * n, g: 80, b: 160 } },
      })
        .jpeg()
        .toFile(path.join(delivery, `shot-00${n}.jpg`));
    }
    const record = createSession({
      vault,
      branch: 'event',
      context: CONTEXT,
      dateIso: '2026-05-04T10:00:00.000Z',
    });
    importsRoot = path.join(vault, 'imports');
    sessionDir = path.join(importsRoot, record.folderName);
    id = record.id;
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cloudOnly.clear();
    cleanupTempDir(tmpRoot);
  });

  async function classified(): Promise<string[]> {
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    const cards = await deriveSessionCards(importsRoot, id);
    for (const [index, card] of cards.entries()) {
      decideShot(importsRoot, id, card.cardId, 'artwork');
      describeShot(importsRoot, id, card.cardId, {
        workTitle: `Piece ${index + 1}`,
        shotVariant: 'wall',
      });
    }
    setStage(importsRoot, id, 'describe');
    return cards.map((card) => card.cardId);
  }

  it('refuses a delivery with a cloud-only file when the source is chosen', async () => {
    evict(path.join(delivery, 'shot-002.jpg'));
    await expect(probeSource(delivery)).rejects.toMatchObject(refusal('shot-002.jpg'));
  });

  it('copies nothing from a delivery with a cloud-only file, and copies all of it once downloaded', async () => {
    const source = path.join(delivery, 'shot-002.jpg');
    evict(source);
    const before = filesBelow(sessionDir);
    await expect(confirmImport(importsRoot, id)).rejects.toMatchObject(refusal('shot-002.jpg'));
    expect(filesBelow(sessionDir)).toEqual(before);

    download(source);
    expect((await confirmImport(importsRoot, id)).copiedCount).toBe(2);
  });

  it('refuses to resume a copy whose placed file has become cloud-only, and leaves it in place', async () => {
    const { editedDir } = await confirmImport(importsRoot, id);
    const placed = path.join(editedDir, 'shot-001.jpg');
    const before = filesBelow(sessionDir);
    evict(placed);
    await expect(confirmImport(importsRoot, id)).rejects.toMatchObject(refusal('shot-001.jpg'));
    expect(filesBelow(sessionDir)).toEqual(before);
  });

  it('refuses to build cards from a cloud-only copy', async () => {
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    evict(path.join(sessionDir, 'edited', 'shot-001.jpg'));
    await expect(deriveSessionCards(importsRoot, id)).rejects.toMatchObject(refusal('shot-001.jpg'));
  });

  it('refuses to plan from a cloud-only copy', async () => {
    await classified();
    evict(path.join(sessionDir, 'edited', 'shot-001.jpg'));
    await expect(planImport(importsRoot, id)).rejects.toMatchObject(refusal('shot-001.jpg'));
  });

  it('writes nothing for a copy that became cloud-only after planning', async () => {
    await classified();
    const { planId } = await planImport(importsRoot, id);
    const targets = getPlannedImport(planId)!.operations.map((op) => op.targetPath);
    const copies = [1, 2].map((n) => path.join(sessionDir, 'edited', `shot-00${n}.jpg`));
    copies.forEach(evict);

    const outcome = await commitImport(importsRoot, id, planId).then(
      (result) => JSON.stringify(result),
      (error: unknown) => String(error),
    );
    expect(outcome).toMatch(/cloud-only/);
    expect(archived()).toEqual([]);
    for (const target of targets) expect(fs.existsSync(target)).toBe(false);
    expect(getSession(importsRoot, id).stage).not.toBe('committed');
    for (const copy of copies) expect(fs.existsSync(copy)).toBe(true);
  });

  it('never reads or replaces a cloud-only file already at the archive path', async () => {
    await classified();
    const first = await planImport(importsRoot, id);
    const target = getPlannedImport(first.planId)!.operations.find((op) =>
      op.sourcePath?.endsWith('shot-001.jpg'),
    )!.targetPath;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(sessionDir, 'edited', 'shot-001.jpg'), target);
    const size = fs.statSync(target).size;
    evict(target);

    const outcome = await planImport(importsRoot, id).then(
      (planned) => JSON.stringify(planned),
      (error: unknown) => String(error),
    );
    expect(outcome).toMatch(/cloud-only/);
    expect(fs.statSync(target).size).toBe(size);
  });

  it('keeps a cloud-only copy when the archived copies are cleaned up', async () => {
    await classified();
    const { planId } = await planImport(importsRoot, id);
    await commitImport(importsRoot, id, planId);
    const copy = path.join(sessionDir, 'edited', 'shot-001.jpg');
    evict(copy);
    expect(await cleanupEditedCopies(importsRoot, id)).toEqual({
      deletedCount: 1,
      keptFiles: ['shot-001.jpg'],
    });
    expect(fs.existsSync(copy)).toBe(true);
  });

  it('does not convert a cloud-only HEIC', async () => {
    const heic = path.join(delivery, 'IMG_0001.HEIC');
    const output = path.join(tmpRoot, 'out', 'IMG_0001.jpeg');
    fs.writeFileSync(heic, 'not local');
    evict(heic);
    await expect(
      convertUnwritableDeliveryToJpeg({ sourcePath: heic, outputJpegPath: output }),
    ).rejects.toMatchObject(refusal('IMG_0001.HEIC'));
    expect(fs.existsSync(output)).toBe(false);
  });
});
