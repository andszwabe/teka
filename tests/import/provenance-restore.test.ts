import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { getLink, upsertLink } from '../../src/core/db/queries';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import { buildSessionProvenance } from '../../src/core/import-session/provenance';
import {
  createSession,
  decideShot,
  setRawsDecision,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { getSessionAssetById, openSessionProvenanceDb } from '../../src/core/sessions/session-db';
import type { IngestPlan, IngestOperation } from '../../src/shared/types';
import type { ImportContext } from '../../src/shared/import-context';
import { writeGeneratedJpeg } from '../fixtures/generated-images';

const DATE = '2026-05-04T10:00:00.000Z';

const FULL_EXPORT = 'alpha.jpg';
const SMALL_EXPORT = 'bravo.jpg';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Provenance Floor',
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

function sha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** A structured pattern, so two deliveries are never PDQ-degenerate copies of each other. */
function patternPixels(width: number, height: number, period: number): Buffer {
  const buffer = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const light = (Math.floor(x / period) + Math.floor(y / period)) % 2 === 0;
      const offset = (y * width + x) * 3;
      buffer[offset] = light ? 235 : 20;
      buffer[offset + 1] = light ? 190 : 40;
      buffer[offset + 2] = light ? 110 : 60;
    }
  }
  return buffer;
}

interface Delivery {
  root: string;
  jpegs: string[];
}

/** Two real JPEGs: the same frame is later hand-placed as the camera original. */
async function makeDelivery(): Promise<Delivery> {
  const root = makeTempDir('teka-prov-delivery-');
  const jpegs: string[] = [];

  for (let index = 0; index < 2; index += 1) {
    const width = 96 + index;
    const filePath = path.join(root, `teka-prov-00${index + 1}.jpg`);
    await sharp(patternPixels(width, 64, index === 0 ? 4 : 7), {
      raw: { width, height: 64, channels: 3 },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
    jpegs.push(filePath);
  }

  return { root, jpegs };
}

interface Session {
  vault: string;
  importsRoot: string;
  sessionDir: string;
  record: SessionRecord;
}

function makeSession(): Session {
  const vault = makeTempDir('teka-prov-vault-');
  const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
  const importsRoot = path.join(vault, 'imports');
  return {
    vault,
    importsRoot,
    sessionDir: path.join(importsRoot, record.folderName),
    record,
  };
}

async function decideEveryCardArtwork(session: Session): Promise<void> {
  const cards = await deriveSessionCards(session.importsRoot, session.record.id);
  expect(cards.length).toBeGreaterThan(0);
  for (const card of cards) {
    decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
  }
}

async function planAndGet(session: Session): Promise<IngestPlan> {
  const planned = await planImport(session.importsRoot, session.record.id);
  const plan = getPlannedImport(planned.planId);
  if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
  return plan;
}

function operationFor(plan: IngestPlan, sourceName: string): IngestOperation | undefined {
  return plan.operations.find((operation) => operation.sourcePath?.endsWith(sourceName));
}

describe('the session provenance pass (D-100)', () => {
  it(
    'fingerprints raw/ and edited/, links by fileSha256, and the plan embeds the block',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      const id = session.record.id;

      setStage(session.importsRoot, id, 'context');
      setStage(session.importsRoot, id, 'source');
      setSource(session.importsRoot, id, delivery.root, 'folder');
      setStage(session.importsRoot, id, 'summary');
      await confirmImport(session.importsRoot, id);
      setStage(session.importsRoot, id, 'copy');
      setStage(session.importsRoot, id, 'classify');

      await decideEveryCardArtwork(session);
      setStage(session.importsRoot, id, 'describe');

      // The artist edited one shot first: its camera original is the export's own bytes, placed
      // before the pass runs. The copy's dedupe only applies to the delivery walk, so this is a
      // plain hand placement.
      const masterName = path.basename(delivery.jpegs[0]);
      const otherName = path.basename(delivery.jpegs[1]);
      const rawPath = path.join(session.sessionDir, 'raw', 'shoot-001.cr3');
      fs.mkdirSync(path.dirname(rawPath), { recursive: true });
      fs.copyFileSync(path.join(session.sessionDir, 'edited', masterName), rawPath);

      const platform = createDefaultPlatformAdapter();
      await buildSessionProvenance(platform, id, session.sessionDir);

      const plan = await planAndGet(session);

      const linked = operationFor(plan, masterName);
      expect(linked, `no plan operation for ${masterName}`).toBeDefined();
      const provenance = linked?.metadata?.provenance;
      expect(provenance).toBeDefined();
      expect(provenance?.linkStatus).toBe('linked');
      expect(provenance?.matchMethod).toBe('hash');
      expect(provenance?.sourceFileName).toBe('shoot-001.cr3');
      expect(provenance?.sourceSha256).toBe(sha256(rawPath));
      expect(typeof provenance?.masterImageDataSha256).toBe('string');
      expect(provenance?.masterImageDataSha256).not.toBeNull();
      expect(provenance?.historyAgent?.startsWith('TEKA')).toBe(true);

      const unlinked = operationFor(plan, otherName);
      expect(unlinked, `no plan operation for ${otherName}`).toBeDefined();
      // `planIngest` embeds a block whenever a link row exists (unchanged D-100 behaviour), so an
      // export with no matching original carries an explicit `unresolved` block with no source —
      // never a fabricated link. `clearSessionLinkSource` is what keeps the source fields null.
      const otherProvenance = unlinked?.metadata?.provenance;
      expect(otherProvenance?.linkStatus).toBe('unresolved');
      expect(otherProvenance?.sourceFileName).toBeNull();
      expect(otherProvenance?.sourceSha256).toBeNull();
    },
    240000,
  );

  it(
    'the copy runs the pass on an edit-first resume, so the plan embeds the block',
    async () => {
      const deliveryRoot = makeTempDir('teka-prov-edit-first-');
      const rawDeliveryPath = path.join(deliveryRoot, 'shoot-002.cr3');
      const jpegBuffer = await sharp(patternPixels(120, 80, 5), {
        raw: { width: 120, height: 80, channels: 3 },
      })
        .jpeg({ quality: 85 })
        .toBuffer();
      fs.writeFileSync(rawDeliveryPath, jpegBuffer);

      const rasterPath = path.join(deliveryRoot, 'teka-prov-edit-first.jpg');
      await sharp(patternPixels(121, 80, 9), {
        raw: { width: 121, height: 80, channels: 3 },
      })
        .jpeg({ quality: 85 })
        .toFile(rasterPath);

      const session = makeSession();
      const id = session.record.id;

      setRawsDecision(session.importsRoot, id, 'edit-first');
      setStage(session.importsRoot, id, 'context');
      setStage(session.importsRoot, id, 'source');
      setSource(session.importsRoot, id, deliveryRoot, 'folder');
      setStage(session.importsRoot, id, 'raws');
      setStage(session.importsRoot, id, 'summary');

      const first = await confirmImport(session.importsRoot, id);
      expect(first.rawsAwaitingEdits).toBe(true);
      setStage(session.importsRoot, id, 'copy');
      setStage(session.importsRoot, id, 'awaiting-edits');

      const rawDir = path.join(session.sessionDir, 'raw');
      const editedDir = path.join(session.sessionDir, 'edited');
      expect(fs.existsSync(path.join(rawDir, 'shoot-002.cr3'))).toBe(true);
      expect(fs.readdirSync(editedDir)).toEqual([]);

      // The artist exports the edit: byte-identical to the original, dropped by hand into edited/.
      fs.copyFileSync(path.join(rawDir, 'shoot-002.cr3'), path.join(editedDir, 'shoot-002.jpg'));

      setStage(session.importsRoot, id, 'source');
      setStage(session.importsRoot, id, 'summary');
      const resumed = await confirmImport(session.importsRoot, id);
      expect(resumed.rawsAwaitingEdits).toBe(false);
      setStage(session.importsRoot, id, 'copy');
      setStage(session.importsRoot, id, 'classify');

      await decideEveryCardArtwork(session);
      setStage(session.importsRoot, id, 'describe');

      const plan = await planAndGet(session);
      const archived = operationFor(plan, 'shoot-002.jpg');
      expect(archived, 'no plan operation for the exported edit').toBeDefined();
      expect(archived?.metadata?.provenance?.linkStatus).toBe('linked');
      expect(archived?.metadata?.provenance?.sourceFileName).toBe('shoot-002.cr3');
    },
    240000,
  );

  /** Two exports of one frame (full size and 420 px), under stems that never stack together. */
  async function siblingExportSession(): Promise<Session> {
    const deliveryRoot = makeTempDir('teka-prov-siblings-');
    const fullPath = path.join(deliveryRoot, FULL_EXPORT);
    await writeGeneratedJpeg(fullPath, 1);
    await sharp(fullPath)
      .resize(420)
      .jpeg({ quality: 82 })
      .toFile(path.join(deliveryRoot, SMALL_EXPORT));

    const session = makeSession();
    setSource(session.importsRoot, session.record.id, deliveryRoot, 'folder');
    await confirmImport(session.importsRoot, session.record.id);
    fs.mkdirSync(path.join(session.sessionDir, 'raw'), { recursive: true });
    return session;
  }

  it(
    'P-29: never links an export to a sibling export, and drops a sibling link stored earlier',
    async () => {
      const session = await siblingExportSession();
      const id = session.record.id;
      await writeGeneratedJpeg(path.join(session.sessionDir, 'raw', 'x.cr3'), 2);
      await decideEveryCardArtwork(session);

      const platform = createDefaultPlatformAdapter();
      const expectNoSource = async (): Promise<void> => {
        await buildSessionProvenance(platform, id, session.sessionDir);
        const plan = await planAndGet(session);
        for (const name of [FULL_EXPORT, SMALL_EXPORT]) {
          const operation = operationFor(plan, name);
          expect(operation, `no plan operation for ${name}`).toBeDefined();
          const provenance = operation?.metadata?.provenance;
          expect(provenance).toBeDefined();
          expect(provenance?.linkStatus).not.toBe('linked');
          expect(provenance?.sourceFileName).toBeNull();
          expect(provenance?.sourceSha256).toBeNull();
        }
      };

      await expectNoSource();

      // The row an earlier build wrote: "linked", but to the sibling export.
      const staleId = `export-${SMALL_EXPORT}`;
      const siblingId = `export-${FULL_EXPORT}`;
      const sdb = openSessionProvenanceDb(platform.getCacheBaseDir(), id);
      try {
        // The seed must land on the rows the pass itself wrote, or it proves nothing.
        expect(getSessionAssetById(sdb.db, staleId)?.originalName).toBe(SMALL_EXPORT);
        expect(getSessionAssetById(sdb.db, siblingId)?.originalName).toBe(FULL_EXPORT);
        upsertLink(sdb.db, {
          assetId: staleId,
          sourceAssetId: siblingId,
          status: 'linked',
          method: 'pdq',
          confidence: 'high',
          evidence: {},
          reason: null,
          updatedAt: DATE,
        });
        expect(getLink(sdb.db, staleId)).toMatchObject({
          status: 'linked',
          sourceAssetId: siblingId,
        });
      } finally {
        sdb.close();
      }

      await expectNoSource();

      const after = openSessionProvenanceDb(platform.getCacheBaseDir(), id);
      try {
        const link = getLink(after.db, staleId);
        expect(link).not.toBeNull();
        expect(link?.status).not.toBe('linked');
        expect(link?.sourceAssetId).toBeNull();
      } finally {
        after.close();
      }
    },
    240000,
  );

  it(
    'P-29: with two originals, an export links to the one it is byte-identical to',
    async () => {
      const session = await siblingExportSession();
      const id = session.record.id;
      const rawDir = path.join(session.sessionDir, 'raw');
      await writeGeneratedJpeg(path.join(rawDir, 'x.cr3'), 2);
      fs.copyFileSync(
        path.join(session.sessionDir, 'edited', FULL_EXPORT),
        path.join(rawDir, 'y.cr3'),
      );
      await decideEveryCardArtwork(session);

      await buildSessionProvenance(createDefaultPlatformAdapter(), id, session.sessionDir);
      const plan = await planAndGet(session);

      const provenance = operationFor(plan, FULL_EXPORT)?.metadata?.provenance;
      expect(provenance?.linkStatus).toBe('linked');
      expect(provenance?.matchMethod).toBe('hash');
      expect(provenance?.sourceFileName).toBe('y.cr3');
    },
    240000,
  );

  it(
    'a delivery without camera originals carries no provenance block',
    async () => {
      const delivery = await makeDelivery();
      const session = makeSession();
      const id = session.record.id;

      setStage(session.importsRoot, id, 'context');
      setStage(session.importsRoot, id, 'source');
      setSource(session.importsRoot, id, delivery.root, 'folder');
      setStage(session.importsRoot, id, 'summary');
      await confirmImport(session.importsRoot, id);
      setStage(session.importsRoot, id, 'copy');
      setStage(session.importsRoot, id, 'classify');

      await decideEveryCardArtwork(session);
      setStage(session.importsRoot, id, 'describe');

      const plan = await planAndGet(session);
      expect(plan.operations.length).toBeGreaterThan(0);
      for (const operation of plan.operations) {
        expect(operation.metadata?.provenance).toBeUndefined();
      }
    },
    240000,
  );
});
