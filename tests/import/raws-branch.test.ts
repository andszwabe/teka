import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import { probeSource } from '../../src/core/import-session/probe';
import {
  createSession,
  decideShot,
  getSession,
  setRawsDecision,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { ImportRefusalError, type SessionRecord } from '../../src/core/import-session/types';
import { RAW_EXTENSIONS } from '../../src/core/scanner/classify';
import type { ImportContext } from '../../src/shared/import-context';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Example Gallery',
  eventName: 'Open Field',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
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

function sha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function hasRawExtension(filePath: string): boolean {
  return RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

interface Delivery {
  root: string;
  raws: string[];
  rasters: string[];
}

/**
 * A synthetic delivery: two camera originals and three edited rasters. The originals are random
 * bytes on purpose — the copy hashes bytes and never decodes a RAW — while the rasters are real
 * small JPEGs so the plan and the commit can read them.
 */
async function makeDelivery(): Promise<Delivery> {
  const root = makeTempDir('teka-raws-delivery-');
  const raws: string[] = [];
  const rasters: string[] = [];

  for (const seq of ['001', '002']) {
    const filePath = path.join(root, `indica-gallery-open-field-${seq}.cr3`);
    fs.writeFileSync(filePath, crypto.randomBytes(4096));
    raws.push(filePath);
  }

  let tick = 0;
  for (const seq of ['001', '002', '003']) {
    const filePath = path.join(root, `indica-gallery-open-field-${seq}.jpg`);
    tick += 1;
    await sharp({
      create: {
        width: 96 + tick,
        height: 64,
        channels: 3,
        background: { r: 30 * tick, g: 80, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
    rasters.push(filePath);
  }

  return { root, raws, rasters };
}

interface Session {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  record: SessionRecord;
}

function makeSession(): Session {
  const vault = makeTempDir('teka-raws-vault-');
  const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
  const importsRoot = path.join(vault, 'imports');
  return {
    vault,
    importsRoot,
    sessionDir: path.join(importsRoot, record.folderName),
    record,
  };
}

function rawDirOf(session: Session): string {
  return path.join(session.sessionDir, 'raw');
}

function editedDirOf(session: Session): string {
  return path.join(session.sessionDir, 'edited');
}

async function stageToSummary(
  session: Session,
  decision: 'edit-first' | 'pre-edited',
): Promise<void> {
  setRawsDecision(session.importsRoot, session.record.id, decision);
  setStage(session.importsRoot, session.record.id, 'context');
  setStage(session.importsRoot, session.record.id, 'source');
  setStage(session.importsRoot, session.record.id, 'raws');
  setStage(session.importsRoot, session.record.id, 'summary');
}

describe('the raws branch (spec §4)', () => {
  it('probes a delivery with camera originals and names them by extension', async () => {
    const delivery = await makeDelivery();
    const probe = await probeSource(delivery.root);

    expect(probe.rawsFound).toBe(true);
    expect(probe.rawsByExtension).toEqual({ '.cr3': 2 });
    expect(probe.imageCount).toBe(5);
  });

  it(
    'edit-first: copies only the originals into raw/, creates an empty edited/, then stops',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');

      const result = await confirmImport(session.importsRoot, session.record.id);

      const placedRaws = walkFiles(rawDirOf(session));
      expect(placedRaws).toHaveLength(2);
      expect(placedRaws.map((filePath) => path.basename(filePath)).sort()).toEqual(
        delivery.raws.map((filePath) => path.basename(filePath)).sort(),
      );
      for (const rawPath of placedRaws) {
        const source = path.join(delivery.root, path.basename(rawPath));
        expect(sha256(rawPath), path.basename(rawPath)).toBe(sha256(source));
      }

      expect(fs.existsSync(editedDirOf(session))).toBe(true);
      expect(walkFiles(editedDirOf(session))).toEqual([]);
      expect(result.copiedCount).toBe(2);
      expect(result.placed.every((placed) => hasRawExtension(placed.fsPath))).toBe(true);

      expect(result.rawsAwaitingEdits).toBe(true);
      expect(result.notification).not.toBeNull();
      const notification = result.notification ?? '';
      expect(notification).toContain(result.rawDir);
      expect(notification).not.toMatch(/wipe/i);
      expect(notification).not.toMatch(/safe to erase/i);
      expect(notification).toMatch(/keep the original raw files on the SD card/i);

      // The copy is the only writer; the record's stage still moves by verb.
      setStage(session.importsRoot, session.record.id, 'copy');
      expect(getSession(session.importsRoot, session.record.id).stage).toBe('copy');
      setStage(session.importsRoot, session.record.id, 'awaiting-edits');
      expect(getSession(session.importsRoot, session.record.id).stage).toBe('awaiting-edits');

      let caught: unknown;
      try {
        setStage(session.importsRoot, session.record.id, 'classify');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ImportRefusalError);
      const refusal = caught as ImportRefusalError;
      // Dedicated code, not STAGE_ILLEGAL: an agent must not mistake the stop state for a typo.
      expect(refusal.code).toBe('RAWS_AWAITING_EDITS');
      expect(refusal.message).toContain('raw/');
      expect(refusal.message).toContain('edited/');
      expect(refusal.message).toMatch(/Resume/);
    },
    240000,
  );

  it(
    'edit-first: brings the sidecars of the originals along, and never replaces one the editor saved',
    async () => {
      const delivery = await makeDelivery();
      const [first, second] = delivery.raws;
      // Both naming habits, with equal bytes: each original still needs its own sidecar.
      const edits = '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>';
      const sidecars = [first.replace(/\.cr3$/, '.xmp'), `${second}.xmp`];
      for (const sidecar of sidecars) fs.writeFileSync(sidecar, edits);
      // It belongs to an edited image, not to an original.
      fs.writeFileSync(delivery.rasters[2].replace(/\.jpg$/, '.xmp'), edits);

      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');
      const result = await confirmImport(session.importsRoot, session.record.id);

      const expected = [...delivery.raws, ...sidecars];
      expect(walkFiles(rawDirOf(session)).map((file) => path.basename(file))).toEqual(
        expected.map((file) => path.basename(file)).sort(),
      );
      for (const source of expected) {
        expect(sha256(path.join(rawDirOf(session), path.basename(source)))).toBe(sha256(source));
      }
      expect(walkFiles(editedDirOf(session))).toEqual([]);
      expect(result.copiedCount).toBe(4);
      expect(result.rawsAwaitingEdits).toBe(true);

      const saved = path.join(rawDirOf(session), path.basename(sidecars[0]));
      fs.writeFileSync(saved, 'edited in the external editor');
      const again = await confirmImport(session.importsRoot, session.record.id);
      expect(again.skippedCount).toBe(4);
      expect(again.rawsAwaitingEdits).toBe(true);
      expect(fs.readFileSync(saved, 'utf8')).toBe('edited in the external editor');
      expect(fs.readFileSync(sidecars[0], 'utf8')).toBe(edits);
    },
    240000,
  );

  it(
    'resume: the exports in edited/ are what classify reads, and the session reaches classify',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');

      const first = await confirmImport(session.importsRoot, session.record.id);
      expect(first.rawsAwaitingEdits).toBe(true);
      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'awaiting-edits');

      // The artist's export (spec §4 branch A step 4): their own files, placed in edited/.
      for (const raster of delivery.rasters) {
        fs.copyFileSync(raster, path.join(editedDirOf(session), path.basename(raster)));
      }
      expect(walkFiles(editedDirOf(session))).toHaveLength(3);

      // Resume reads the exports placed in edited/ without re-reading the delivery.
      setStage(session.importsRoot, session.record.id, 'source');
      setStage(session.importsRoot, session.record.id, 'summary');
      const resumed = await confirmImport(session.importsRoot, session.record.id);

      expect(resumed.rawsAwaitingEdits).toBe(false);
      expect(resumed.notification).toBeNull();
      expect(resumed.copiedCount).toBe(0);
      expect(resumed.skippedCount).toBe(3);
      expect(walkFiles(rawDirOf(session))).toHaveLength(2);
      expect(walkFiles(editedDirOf(session))).toHaveLength(3);

      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'classify');
      expect(getSession(session.importsRoot, session.record.id).stage).toBe('classify');

      const cards = await deriveSessionCards(session.importsRoot, session.record.id);
      expect(cards).toHaveLength(3);
      expect(
        cards.every((card) =>
          card.files.every((file) => !hasRawExtension(file.fileNameNfc)),
        ),
      ).toBe(true);
    },
    240000,
  );

  it(
    'resume succeeds when the original source folder is gone (SD card unmounted)',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');

      const first = await confirmImport(session.importsRoot, session.record.id);
      expect(first.rawsAwaitingEdits).toBe(true);
      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'awaiting-edits');

      for (const raster of delivery.rasters) {
        fs.copyFileSync(raster, path.join(editedDirOf(session), path.basename(raster)));
      }

      // Unmount / delete the original delivery folder before resuming.
      fs.rmSync(delivery.root, { recursive: true, force: true });
      expect(fs.existsSync(delivery.root)).toBe(false);

      setStage(session.importsRoot, session.record.id, 'source');
      setStage(session.importsRoot, session.record.id, 'summary');
      const resumed = await confirmImport(session.importsRoot, session.record.id);

      expect(resumed.rawsAwaitingEdits).toBe(false);
      expect(resumed.notification).toBeNull();
      expect(resumed.copiedCount).toBe(0);
      expect(resumed.skippedCount).toBe(3);
      expect(resumed.placed).toHaveLength(3);
      expect(
        resumed.placed.every((entry) => entry.fsPath.startsWith(editedDirOf(session))),
      ).toBe(true);

      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'classify');
      const cards = await deriveSessionCards(session.importsRoot, session.record.id);
      expect(cards).toHaveLength(3);
    },
    240000,
  );

  /** Runs a copy that fails on one unreadable source file, as when the card is pulled partway. */
  async function interruptCopy(session: Session, unreadable: string): Promise<void> {
    fs.chmodSync(unreadable, 0o000);
    try {
      await expect(
        confirmImport(session.importsRoot, session.record.id),
      ).rejects.toMatchObject({ code: 'SOURCE_UNREADABLE' });
    } finally {
      fs.chmodSync(unreadable, 0o644);
    }
  }

  it.skipIf(process.getuid?.() === 0)(
    'an interrupted copy is never reported complete once the card is gone',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');

      await interruptCopy(session, delivery.raws[1]);
      expect(walkFiles(rawDirOf(session))).toHaveLength(1);

      const parked = `${delivery.root}-unmounted`;
      tmpDirs.push(parked);
      fs.renameSync(delivery.root, parked);
      await expect(
        confirmImport(session.importsRoot, session.record.id),
      ).rejects.toMatchObject({ code: 'SOURCE_UNREADABLE' });

      // Exports already dropped into edited/ do not make the missing original appear.
      const exported = path.join(editedDirOf(session), path.basename(delivery.rasters[0]));
      fs.copyFileSync(path.join(parked, path.basename(delivery.rasters[0])), exported);
      await expect(
        confirmImport(session.importsRoot, session.record.id),
      ).rejects.toMatchObject({ code: 'SOURCE_UNREADABLE' });
      fs.rmSync(exported);

      // With the card back the copy finishes, and only then may the card go.
      fs.renameSync(parked, delivery.root);
      const finished = await confirmImport(session.importsRoot, session.record.id);
      expect(finished.rawsAwaitingEdits).toBe(true);
      expect(walkFiles(rawDirOf(session))).toHaveLength(2);

      fs.renameSync(delivery.root, parked);
      const waiting = await confirmImport(session.importsRoot, session.record.id);
      expect(waiting.rawsAwaitingEdits).toBe(true);
    },
    240000,
  );

  it.skipIf(process.getuid?.() === 0)(
    'edit-first without originals: a retry copies the rasters an interrupted copy missed',
    async () => {
      const delivery = await makeDelivery();
      for (const raw of delivery.raws) fs.rmSync(raw);
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'edit-first');

      await interruptCopy(session, delivery.rasters[2]);
      expect(walkFiles(editedDirOf(session))).toHaveLength(2);

      const retried = await confirmImport(session.importsRoot, session.record.id);
      expect(retried.copiedCount).toBe(1);
      expect(retried.skippedCount).toBe(2);
      expect(walkFiles(editedDirOf(session))).toHaveLength(3);
    },
    240000,
  );

  it(
    'pre-edited: originals into raw/, rasters into edited/, and classify is reachable',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'pre-edited');

      const result = await confirmImport(session.importsRoot, session.record.id);

      expect(walkFiles(rawDirOf(session))).toHaveLength(2);
      expect(walkFiles(editedDirOf(session))).toHaveLength(3);
      expect(result.rawsAwaitingEdits).toBe(false);
      expect(result.notification).toBeNull();

      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'classify');
      expect(getSession(session.importsRoot, session.record.id).stage).toBe('classify');
    },
    240000,
  );

  it(
    'plans and commits without ever handing a RAW path to an archive operation',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      setSource(session.importsRoot, session.record.id, delivery.root, 'folder');
      await stageToSummary(session, 'pre-edited');

      await confirmImport(session.importsRoot, session.record.id);
      setStage(session.importsRoot, session.record.id, 'copy');
      setStage(session.importsRoot, session.record.id, 'classify');

      const cards = await deriveSessionCards(session.importsRoot, session.record.id);
      expect(cards).toHaveLength(3);
      for (const card of cards) {
        decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
      }

      const planned = await planImport(session.importsRoot, session.record.id);
      const plan = getPlannedImport(planned.planId);
      if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
      expect(plan.operations.length).toBeGreaterThan(0);

      for (const operation of plan.operations) {
        expect(hasRawExtension(operation.targetPath), operation.targetPath).toBe(false);
        if (operation.sourcePath) {
          expect(hasRawExtension(operation.sourcePath), operation.sourcePath).toBe(false);
        }
      }

      const rawBefore = walkFiles(rawDirOf(session)).map((filePath) => ({
        name: path.basename(filePath),
        hash: sha256(filePath),
      }));

      const committed = await commitImport(session.importsRoot, session.record.id);
      expect(committed.filesWritten).toBe(plan.operations.length);
      expect(getSession(session.importsRoot, session.record.id).stage).toBe('committed');

      // The originals were never touched again: same bytes, same place, and still only two.
      const rawAfter = walkFiles(rawDirOf(session));
      expect(rawAfter.map((filePath) => path.basename(filePath))).toEqual(
        rawBefore.map((entry) => entry.name),
      );
      for (const entry of rawBefore) {
        expect(sha256(path.join(rawDirOf(session), entry.name))).toBe(entry.hash);
      }
      for (const source of delivery.raws) {
        const placed = path.join(rawDirOf(session), path.basename(source));
        expect(sha256(placed)).toBe(sha256(source));
      }
    },
    600000,
  );
});
