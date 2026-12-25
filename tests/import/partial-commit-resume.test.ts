import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import {
  IMPORT_REPORT_FILE,
  cleanupEditedCopies,
  commitImport,
} from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  listResumable,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { ImportRefusalError } from '../../src/core/import-session/types';
import { executeIngestPlan, planIngest } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { canCommitPlan } from '../../src/shared/import-wizard-rules';
import type { ImportContext } from '../../src/shared/import-context';
import type { ArtworkObjectEntry, IngestCard, IngestCardFile, IngestRequest } from '../../src/shared/types';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: 'Anna Nowak',
  eventName: 'Partial Resume Show',
  credit: '',
  year: '2026',
  venue: 'indica gallery',
  city: 'Warsaw',
  country: 'Poland',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Katarzyna Kobro',
};

const tmpDirs: string[] = [];
let exiftool: PersistentExifToolEngine;

beforeAll(() => {
  exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
});

afterAll(async () => {
  await exiftool.close().catch(() => undefined);
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

/**
 * Generates a rich multi-block raw RGB pattern so PDQ perceptual hashing produces distinct,
 * stable hashes across downscales of the same frame.
 */
function buildPatternPixels(width: number, height: number, seed: number): Buffer {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const bandY = Math.floor((y * 8) / height);
    for (let x = 0; x < width; x += 1) {
      const bandX = Math.floor((x * 8) / width);
      const offset = (y * width + x) * 3;
      const cell = (bandX * 13 + bandY * 29 + seed * 47) % 256;
      const wave = Math.floor(
        127 + 120 * Math.sin(((x + seed * 37) / width) * Math.PI * 5 + (y / height) * Math.PI * 3),
      );
      buf[offset] = (cell * 3 + wave) % 256;
      buf[offset + 1] = ((bandY * 53 + seed * 19 + wave) % 256);
      buf[offset + 2] = ((bandX * 67 + seed * 31 + 255 - wave) % 256);
    }
  }
  return buf;
}

async function writePatternTiff(filePath: string, width: number, height: number, seed: number): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const raw = buildPatternPixels(width, height, seed);
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .tiff({ compression: 'lzw' })
    .toFile(filePath);
}

async function writePatternJpeg(filePath: string, width: number, height: number, seed: number): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const raw = buildPatternPixels(width, height, seed);
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toFile(filePath);
}

async function writeDownscaledJpeg(sourcePath: string, targetPath: string, width: number, height: number): Promise<void> {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  await sharp(sourcePath)
    .resize(width, height)
    .jpeg({ quality: 88 })
    .toFile(targetPath);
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

interface FileSnapshot {
  size: number;
  mtimeMs: number;
  sha256: string;
  instanceId: unknown;
  history: unknown;
}

async function snapshotArchivedFile(filePath: string): Promise<FileSnapshot> {
  const stat = fs.statSync(filePath);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  const tags = await exiftool.readRawTags(filePath);
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sha256,
    instanceId: tags['XMP-xmpMM:InstanceID'],
    history: tags['XMP-xmpMM:History'],
  };
}

describe('S4-13: one bad card fails alone and partial commit stays resumable', () => {
  it(
    'plans around a colliding card, commits the valid shots at stage describe, and resumes to committed once fixed',
    async () => {
      const delivery = makeTempDir('teka-partial-delivery-');
      const vault = makeTempDir('teka-partial-vault-');

      // Shot 1: valid master JPEG + downscaled web JPEG -> reserves `shared-piece_web_wall.jpg`.
      const shot1Master = path.join(delivery, 'hr', 'shot_001.jpg');
      await writePatternJpeg(shot1Master, 1200, 900, 1);
      await writeDownscaledJpeg(shot1Master, path.join(delivery, 'web', 'shot_001.jpg'), 400, 300);

      // Shot 2: single master TIFF with no `web` copy; assigned 'Exhausted Piece' + 'wall'.
      // Pre-populating all 999 web JPEG slots on disk forces its auto-generated web JPEG to exhaust
      // sequence allocation and fail planning cleanly for Shot 2 alone.
      const shot2Master = path.join(delivery, 'hr', 'shot_002.tif');
      await writePatternTiff(shot2Master, 1200, 900, 2);

      // Shot 3: valid TIFF master + downscaled web JPEG under its own work title.
      const shot3Master = path.join(delivery, 'hr', 'shot_003.tif');
      await writePatternTiff(shot3Master, 1200, 900, 3);
      await writeDownscaledJpeg(shot3Master, path.join(delivery, 'web', 'shot_003.jpg'), 400, 300);

      const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
      const sessionDir = path.join(importsRoot, record.folderName);
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, delivery, 'folder');
      setStage(importsRoot, id, 'summary');
      setStage(importsRoot, id, 'copy');
      await confirmImport(importsRoot, id);
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards).toHaveLength(3);
      const card1 = cards.find((c) => c.seq === 1);
      const card2 = cards.find((c) => c.seq === 2);
      const card3 = cards.find((c) => c.seq === 3);
      if (!card1 || !card2 || !card3) {
        throw new Error(`Expected 3 sequenced cards, got: ${cards.map((c) => c.baseName).join(', ')}`);
      }

      for (const card of [card1, card2, card3]) {
        decideShot(importsRoot, id, card.cardId, 'artwork');
      }
      describeShot(importsRoot, id, card1.cardId, { workTitle: 'Shared Piece', shotVariant: 'wall' });
      describeShot(importsRoot, id, card2.cardId, { workTitle: 'Exhausted Piece', shotVariant: 'wall' });
      describeShot(importsRoot, id, card3.cardId, { workTitle: 'Second Piece', shotVariant: 'wall' });
      setStage(importsRoot, id, 'describe');

      // Pre-populate all 999 web JPEG slots for `exhausted-piece` (`wall` variant), leaving
      // `exhausted-piece_master/` absent so `isSameIngestedContent` is never called.
      const exhaustedDir = path.join(vault, '2026', 'exhausted-piece');
      fs.mkdirSync(exhaustedDir, { recursive: true });
      fs.writeFileSync(path.join(exhaustedDir, 'exhausted-piece_web_wall.jpg'), '');
      for (let seq = 1; seq <= 998; seq += 1) {
        const suffix = String(seq).padStart(2, '0');
        fs.writeFileSync(path.join(exhaustedDir, `exhausted-piece_web_wall_${suffix}.jpg`), '');
      }

      // 1. planImport returns 2 planned shots + 1 failedCards entry naming the colliding shot, without throwing.
      const planned1 = await planImport(importsRoot, id);
      expect(planned1.summary.artworks).toBe(2);
      expect(planned1.summary.willWrite).toBe(4);
      expect(planned1.summary.failedCards).toHaveLength(1);
      expect(planned1.summary.failedCards?.[0]).toEqual({
        cardId: card2.cardId,
        baseName: card2.baseName,
        reason: `Could not resolve collision-free filename for ${card2.baseName}`,
      });

      const preExistingFiles = new Set(archiveFiles(vault));
      const newlyArchivedFiles = () => archiveFiles(vault).filter((f) => !preExistingFiles.has(f));

      // 2. commitImport archives the 2 valid shots, leaves the 3rd behind, keeps stage 'describe',
      //    remains listed in listResumable, and refuses cleanupEditedCopies.
      const commit1 = await commitImport(importsRoot, id, planned1.planId);
      expect(commit1.filesWritten).toBe(4);
      expect(commit1.partial).toBe(true);
      expect(commit1.committedShots).toBe(2);
      expect(commit1.remainingShots).toBe(1);
      expect(commit1.failedCards).toHaveLength(1);
      expect(commit1.failedCards?.[0].cardId).toBe(card2.cardId);

      const archivedAfterPass1 = newlyArchivedFiles();
      expect(archivedAfterPass1).toHaveLength(4);
      expect(archivedAfterPass1.some((f) => f.includes('exhausted-piece'))).toBe(false);

      const report1 = JSON.parse(
        fs.readFileSync(path.join(sessionDir, IMPORT_REPORT_FILE), 'utf8'),
      ) as {
        partial: boolean;
        committedShots: number;
        remainingShots: number;
        failedCards: Array<{ cardId: string; baseName: string; reason: string }>;
      };
      expect(report1.partial).toBe(true);
      expect(report1.committedShots).toBe(2);
      expect(report1.remainingShots).toBe(1);
      expect(report1.failedCards).toEqual(planned1.summary.failedCards);

      const afterPass1Record = getSession(importsRoot, id);
      expect(afterPass1Record.stage).toBe('describe');
      expect(typeof afterPass1Record.shots[card1.cardId]?.committedAt).toBe('string');
      expect(typeof afterPass1Record.shots[card3.cardId]?.committedAt).toBe('string');
      expect(afterPass1Record.shots[card2.cardId]?.committedAt).toBeUndefined();

      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(true);

      let cleanupError: unknown;
      try {
        await cleanupEditedCopies(importsRoot, id);
      } catch (err) {
        cleanupError = err;
      }
      expect(cleanupError).toBeInstanceOf(ImportRefusalError);
      expect((cleanupError as ImportRefusalError).code).toBe('STAGE_ILLEGAL');

      // Snapshot the 4 archived files before pass 2 so we can verify they are completely untouched.
      const snapshotsBeforePass2 = new Map<string, FileSnapshot>();
      for (const file of archivedAfterPass1) {
        snapshotsBeforePass2.set(file, await snapshotArchivedFile(file));
      }

      // While Shot 2 still fails, re-planning returns a zero-write summary with Shot 2 in failedCards.
      const zeroPlan = await planImport(importsRoot, id);
      expect(zeroPlan.summary.artworks).toBe(0);
      expect(zeroPlan.summary.views).toBe(0);
      expect(zeroPlan.summary.willWrite).toBe(0);
      expect(zeroPlan.summary.alreadyCommitted).toBe(2);
      expect(zeroPlan.summary.validationValid).toBe(true);
      expect(zeroPlan.summary.failedCards).toHaveLength(1);
      expect(zeroPlan.summary.failedCards?.[0].cardId).toBe(card2.cardId);
      expect(canCommitPlan(zeroPlan.summary)).toBe(false);

      // 3. Fix Shot 2 in Describe by switching its variant to `detail`, leaving `edited/` files intact.
      describeShot(importsRoot, id, card2.cardId, {
        workTitle: 'Exhausted Piece',
        shotVariant: 'detail',
      });

      const planned2 = await planImport(importsRoot, id);
      expect(planned2.summary.artworks).toBe(1);
      expect(planned2.summary.willWrite).toBe(2);
      expect(planned2.summary.failedCards).toEqual([]);
      expect(planned2.summary.alreadyCommitted).toBe(2);

      const commit2 = await commitImport(importsRoot, id, planned2.planId);
      expect(commit2.filesWritten).toBe(2);
      expect(commit2.partial).toBe(false);
      expect(commit2.committedShots).toBe(1);
      expect(commit2.remainingShots).toBe(0);
      expect(commit2.failedCards).toEqual([]);

      const archivedAfterPass2 = newlyArchivedFiles();
      expect(archivedAfterPass2).toHaveLength(6);
      expect(
        archivedAfterPass2.some((f) => path.basename(f) === 'exhausted-piece_master_detail.tif'),
      ).toBe(true);
      expect(
        archivedAfterPass2.some((f) => path.basename(f) === 'exhausted-piece_web_detail.jpg'),
      ).toBe(true);

      const afterPass2Record = getSession(importsRoot, id);
      expect(afterPass2Record.stage).toBe('committed');
      expect(typeof afterPass2Record.shots[card2.cardId]?.committedAt).toBe('string');
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(false);

      // Assert the two already-archived shots were untouched: same mtime, bytes, sha256, InstanceID, History.
      for (const [file, before] of snapshotsBeforePass2.entries()) {
        const after = await snapshotArchivedFile(file);
        expect(after.size).toBe(before.size);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(after.sha256).toBe(before.sha256);
        expect(after.instanceId).toEqual(before.instanceId);
        expect(after.history).toEqual(before.history);
      }

      // Cleanup is now permitted after the session reaches 'committed'.
      expect((await cleanupEditedCopies(importsRoot, id)).deletedCount).toBeGreaterThan(0);
    },
    600000,
  );

  it('rolls back reservedLowerPaths on card failure and returns zero-write plan when all cards fail', async () => {
    const incoming = makeTempDir('teka-rollback-in-');
    const archive = makeTempDir('teka-rollback-arc-');

    const aMaster = path.join(incoming, 'a.jpg');
    const aWeb = path.join(incoming, 'a_web.jpg');
    const bMaster = path.join(incoming, 'b.tif');
    const bUnsupported = path.join(incoming, 'b_web.xyz');
    const cMaster = path.join(incoming, 'c.tif');
    const cWeb = path.join(incoming, 'c_web.png');

    await writePatternJpeg(aMaster, 800, 600, 11);
    await writeDownscaledJpeg(aMaster, aWeb, 300, 225);
    await writePatternTiff(bMaster, 800, 600, 12);
    fs.writeFileSync(bUnsupported, 'unsupported');
    await writePatternTiff(cMaster, 800, 600, 13);
    await sharp(cMaster).resize(300, 225).png().toFile(cWeb);

    const makeCardFile = (
      fsPath: string,
      ext: string,
      role: 'master' | 'web',
      width: number,
      height: number,
    ): IngestCardFile => ({
      rawFsPath: fsPath,
      fileNameNfc: path.basename(fsPath),
      extension: ext,
      mediaFamily: 'raster',
      pixelWidth: width,
      pixelHeight: height,
      stSize: fs.statSync(fsPath).size,
      stMtimeMs: fs.statSync(fsPath).mtimeMs,
      isDataless: false,
      imageRole: role,
      verdict: 'verified',
      qualityHint: role === 'master' ? 'high' : 'low',
      reducedCopy: false,
      variantLabel: null,
      flags: [],
    });

    const cards: IngestCard[] = [
      {
        cardId: 'card-a',
        baseName: 'card_a',
        seq: 1,
        seriesTemplate: 'card_#',
        previewFsPath: aWeb,
        hasJpeg: true,
        hasDerivative: true,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [
          makeCardFile(aMaster, '.jpg', 'master', 800, 600),
          makeCardFile(aWeb, '.jpg', 'web', 300, 225),
        ],
      },
      {
        cardId: 'card-b',
        baseName: 'card_b',
        seq: 2,
        seriesTemplate: 'card_#',
        previewFsPath: bMaster,
        hasJpeg: false,
        hasDerivative: true,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [
          makeCardFile(bMaster, '.tif', 'master', 800, 600),
          makeCardFile(bUnsupported, '.xyz', 'web', 300, 225),
        ],
      },
      {
        cardId: 'card-c',
        baseName: 'card_c',
        seq: 3,
        seriesTemplate: 'card_#',
        previewFsPath: cWeb,
        hasJpeg: false,
        hasDerivative: true,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [
          makeCardFile(cMaster, '.tif', 'master', 800, 600),
          makeCardFile(cWeb, '.png', 'web', 300, 225),
        ],
      },
    ];

    const sharedArtwork: ArtworkObjectEntry = {
      invNo: 'ART-2026-0001',
      title: 'Work R',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Oil on canvas',
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    };

    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: incoming,
      targetArchiveRoot: archive,
      items: [
        { cardId: 'card-a', classification: 'artwork', artwork: sharedArtwork, shotVariant: 'wall' },
        { cardId: 'card-b', classification: 'artwork', artwork: sharedArtwork, shotVariant: 'wall' },
        { cardId: 'card-c', classification: 'artwork', artwork: sharedArtwork, shotVariant: 'wall' },
      ],
    };

    const plan = await planIngest(request, cards);
    expect(plan.failedCards).toHaveLength(1);
    expect(plan.failedCards?.[0].cardId).toBe('card-b');
    expect(plan.failedCards?.[0].reason).toMatch(/Unsupported metadata write target extension \(\.xyz\)/);

    // Card B's master reservation (`work-r_master_wall.tif`) must be rolled back so Card C takes it unnumbered,
    // and no op from Card B survives.
    expect(
      plan.operations.some((op) => op.sourcePath === bMaster || op.sourcePath === bUnsupported),
    ).toBe(false);
    const cMasterOp = plan.operations.find((op) => op.sourcePath === cMaster);
    expect(cMasterOp).toBeDefined();
    expect(path.basename(cMasterOp?.targetPath ?? '')).toBe('work-r_master_wall.tif');
    expect(plan.plannedCardIds).toEqual(['card-a', 'card-c']);

    // When zero cards plan successfully, planIngest returns a zero-write plan with failedCards populated.
    const badCards: IngestCard[] = [
      {
        ...cards[1],
        cardId: 'bad-1',
        baseName: 'bad_one',
        files: [cards[1].files[0], { ...cards[1].files[0], fileNameNfc: 'b2.tif' }],
      },
      {
        ...cards[1],
        cardId: 'bad-2',
        baseName: 'bad_two',
        files: [cards[1].files[0], { ...cards[1].files[0], fileNameNfc: 'b3.tif' }],
      },
    ];
    const allFailedPlan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          { cardId: 'bad-1', classification: 'artwork', artwork: sharedArtwork },
          { cardId: 'bad-2', classification: 'artwork', artwork: sharedArtwork },
        ],
      },
      badCards,
    );
    expect(allFailedPlan.operations).toEqual([]);
    expect(allFailedPlan.plannedCardIds).toEqual([]);
    expect(allFailedPlan.validation.valid).toBe(true);
    expect(allFailedPlan.failedCards).toHaveLength(2);
    expect(allFailedPlan.failedCards?.map((f) => f.cardId)).toEqual(['bad-1', 'bad-2']);
    expect(allFailedPlan.failedCards?.map((f) => f.baseName)).toEqual(['bad_one', 'bad_two']);
    expect(allFailedPlan.failedCards?.every((f) => f.reason.length > 0)).toBe(true);
  });

  it('omits orphaned exhibition text operations when all attempted cards fail', async () => {
    const incoming = makeTempDir('teka-ex-text-fail-in-');
    const archive = makeTempDir('teka-ex-text-fail-arc-');
    const masterPath = path.join(incoming, 'shot_001.tif');
    await writePatternTiff(masterPath, 800, 600, 21);
    const stat = fs.statSync(masterPath);

    const masterFile: IngestCardFile = {
      rawFsPath: masterPath,
      fileNameNfc: 'shot_001.tif',
      extension: '.tif',
      mediaFamily: 'raster',
      pixelWidth: 800,
      pixelHeight: 600,
      stSize: stat.size,
      stMtimeMs: stat.mtimeMs,
      isDataless: false,
      imageRole: 'master',
      verdict: 'verified',
      qualityHint: 'high',
      reducedCopy: false,
      variantLabel: null,
      flags: [],
    };

    const failingCard: IngestCard = {
      cardId: 'bad-ex-1',
      baseName: 'shot_001',
      seq: 1,
      seriesTemplate: 'shot_###',
      previewFsPath: masterPath,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [masterFile, { ...masterFile, fileNameNfc: 'shot_001_dup.tif' }],
    };

    const plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        exhibition: {
          showKind: 'solo',
          year: '2026',
          venue: 'indica gallery',
          showTitle: 'Show',
          openingDate: '2026-05-01',
          city: 'Warsaw',
          country: 'Poland',
          curator: '',
          photographer: 'Anna Nowak',
          credit: '',
          exhibitionText: 'Curatorial text.',
        },
        items: [
          {
            cardId: 'bad-ex-1',
            classification: 'artwork',
            artwork: {
              invNo: 'ART-2026-0002',
              title: 'Orphaned Work',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil on canvas',
              heightCm: null,
              widthCm: null,
              depthCm: null,
              dimensionsRaw: null,
              copyright: null,
            },
          },
        ],
      },
      [failingCard],
    );

    expect(plan.operations).toEqual([]);
    expect(plan.plannedCardIds).toEqual([]);
    expect(plan.failedCards).toHaveLength(1);
    expect(plan.failedCards?.[0].cardId).toBe('bad-ex-1');
  });

  it('returns a zero-write PlanSummary with failedCards from planImport when all pending cards fail on a fresh session', async () => {
    const delivery = makeTempDir('teka-fresh-zero-delivery-');
    const vault = makeTempDir('teka-fresh-zero-vault-');
    await writePatternTiff(path.join(delivery, 'shot_001.tif'), 800, 600, 31);

    const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
    const importsRoot = path.join(vault, 'imports');
    const id = record.id;

    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    setStage(importsRoot, id, 'copy');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'classify');

    const cards = await deriveSessionCards(importsRoot, id);
    expect(cards).toHaveLength(1);
    const card = cards[0];

    decideShot(importsRoot, id, card.cardId, 'artwork');
    describeShot(importsRoot, id, card.cardId, { workTitle: 'Blocked Work', shotVariant: 'wall' });
    setStage(importsRoot, id, 'describe');

    const blockedDir = path.join(vault, '2026', 'blocked-work');
    fs.mkdirSync(blockedDir, { recursive: true });
    fs.writeFileSync(path.join(blockedDir, 'blocked-work_web_wall.jpg'), '');
    for (let seq = 1; seq <= 998; seq += 1) {
      const suffix = String(seq).padStart(2, '0');
      fs.writeFileSync(path.join(blockedDir, `blocked-work_web_wall_${suffix}.jpg`), '');
    }

    const planned = await planImport(importsRoot, id);
    expect(planned.summary.artworks).toBe(0);
    expect(planned.summary.views).toBe(0);
    expect(planned.summary.willWrite).toBe(0);
    expect(planned.summary.alreadyCommitted).toBe(0);
    expect(planned.summary.validationValid).toBe(true);
    expect(planned.summary.failedCards).toHaveLength(1);
    expect(planned.summary.failedCards?.[0]).toEqual({
      cardId: card.cardId,
      baseName: card.baseName,
      reason: `Could not resolve collision-free filename for ${card.baseName}`,
    });
    expect(canCommitPlan(planned.summary)).toBe(false);
  });
});

describe('GAP-6: reserveStackPaths reserves generated web JPEG targets during sequence allocation', () => {
  const makeCardFile = (
    fsPath: string,
    ext: string,
    role: 'master' | 'web',
    width: number,
    height: number,
  ): IngestCardFile => ({
    rawFsPath: fsPath,
    fileNameNfc: path.basename(fsPath),
    extension: ext,
    mediaFamily: 'raster',
    pixelWidth: width,
    pixelHeight: height,
    stSize: fs.statSync(fsPath).size,
    stMtimeMs: fs.statSync(fsPath).mtimeMs,
    isDataless: false,
    imageRole: role,
    verdict: 'verified',
    qualityHint: role === 'master' ? 'high' : 'low',
    reducedCopy: false,
    variantLabel: null,
    flags: [],
  });

  const makeArtwork = (title: string): ArtworkObjectEntry => ({
    invNo: 'ART-2026-0001',
    title,
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'Oil on canvas',
    heightCm: null,
    widthCm: null,
    depthCm: null,
    dimensionsRaw: null,
    copyright: null,
  });

  async function writePatternPng(
    filePath: string,
    width: number,
    height: number,
    seed: number,
  ): Promise<void> {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    await sharp(buildPatternPixels(width, height, seed), {
      raw: { width, height, channels: 3 },
    })
      .png()
      .toFile(filePath);
  }

  it('auto-sequences mixed-extension cards in the same batch when generating web JPEGs', async () => {
    const incoming = makeTempDir('teka-gap6-mixed-in-');
    const archive = makeTempDir('teka-gap6-mixed-arc-');

    const c1Master = path.join(incoming, 'c1.jpg');
    const c1Web = path.join(incoming, 'c1_web.jpg');
    const c2Master = path.join(incoming, 'c2.tif');
    const c3Master = path.join(incoming, 'c3.png');

    await writePatternJpeg(c1Master, 1000, 750, 1);
    await writeDownscaledJpeg(c1Master, c1Web, 400, 300);
    await writePatternTiff(c2Master, 1000, 750, 2);
    await writePatternPng(c3Master, 1000, 750, 3);

    const cards: IngestCard[] = [
      {
        cardId: 'card-1',
        baseName: 'card_1',
        seq: 1,
        seriesTemplate: 'card_#',
        previewFsPath: c1Web,
        hasJpeg: true,
        hasDerivative: true,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [
          makeCardFile(c1Master, '.jpg', 'master', 1000, 750),
          makeCardFile(c1Web, '.jpg', 'web', 400, 300),
        ],
      },
      {
        cardId: 'card-2',
        baseName: 'card_2',
        seq: 2,
        seriesTemplate: 'card_#',
        previewFsPath: c2Master,
        hasJpeg: false,
        hasDerivative: false,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [makeCardFile(c2Master, '.tif', 'master', 1000, 750)],
      },
      {
        cardId: 'card-3',
        baseName: 'card_3',
        seq: 3,
        seriesTemplate: 'card_#',
        previewFsPath: c3Master,
        hasJpeg: false,
        hasDerivative: false,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [makeCardFile(c3Master, '.png', 'master', 1000, 750)],
      },
    ];

    const artwork = makeArtwork('Mixed Work');
    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          { cardId: 'card-1', classification: 'artwork', artwork, shotVariant: 'wall' },
          { cardId: 'card-2', classification: 'artwork', artwork, shotVariant: 'wall' },
          { cardId: 'card-3', classification: 'artwork', artwork, shotVariant: 'wall' },
        ],
      },
      cards,
    );

    expect(plan.failedCards ?? []).toEqual([]);
    expect(plan.plannedCardIds).toEqual(['card-1', 'card-2', 'card-3']);

    const c1MasterOp = plan.operations.find((op) => op.sourcePath === c1Master);
    const c1WebOp = plan.operations.find((op) => op.sourcePath === c1Web);
    expect(path.basename(c1MasterOp?.targetPath ?? '')).toBe('mixed-work_master_wall.jpg');
    expect(path.basename(c1WebOp?.targetPath ?? '')).toBe('mixed-work_web_wall.jpg');

    const c2MasterOp = plan.operations.find((op) => op.sourcePath === c2Master);
    const c2GenOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === c2MasterOp?.targetPath,
    );
    expect(path.basename(c2MasterOp?.targetPath ?? '')).toBe('mixed-work_master_wall_01.tif');
    expect(path.basename(c2GenOp?.targetPath ?? '')).toBe('mixed-work_web_wall_01.jpg');

    const c3MasterOp = plan.operations.find((op) => op.sourcePath === c3Master);
    const c3GenOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === c3MasterOp?.targetPath,
    );
    expect(path.basename(c3MasterOp?.targetPath ?? '')).toBe('mixed-work_master_wall_02.png');
    expect(path.basename(c3GenOp?.targetPath ?? '')).toBe('mixed-work_web_wall_02.jpg');

    expect(plan.missingJpegTargets.map((p) => path.basename(p))).toEqual([
      'mixed-work_web_wall_01.jpg',
      'mixed-work_web_wall_02.jpg',
    ]);
  });

  it('auto-sequences when a pre-existing web JPEG is already on disk instead of silently skipping generation', async () => {
    const incoming = makeTempDir('teka-gap6-disk-in-');
    const archive = makeTempDir('teka-gap6-disk-arc-');

    const existingWeb = path.join(archive, '2026', 'disk-work', 'disk-work_web_wall.jpg');
    await writePatternJpeg(existingWeb, 400, 300, 21);

    const masterTif = path.join(incoming, 'disk.tif');
    await writePatternTiff(masterTif, 1000, 750, 22);

    const card: IngestCard = {
      cardId: 'disk-card',
      baseName: 'disk',
      seq: 1,
      seriesTemplate: 'disk',
      previewFsPath: masterTif,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(masterTif, '.tif', 'master', 1000, 750)],
    };

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          {
            cardId: 'disk-card',
            classification: 'artwork',
            artwork: makeArtwork('Disk Work'),
            shotVariant: 'wall',
          },
        ],
      },
      [card],
    );

    const masterOp = plan.operations.find((op) => op.sourcePath === masterTif);
    const genOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === masterOp?.targetPath,
    );
    expect(path.basename(masterOp?.targetPath ?? '')).toBe('disk-work_master_wall_01.tif');
    expect(path.basename(genOp?.targetPath ?? '')).toBe('disk-work_web_wall_01.jpg');
    expect(plan.missingJpegTargets.map((p) => path.basename(p))).toContain(
      'disk-work_web_wall_01.jpg',
    );
  });

  it('preserves idempotent re-ingest when master and generated web already exist on disk', async () => {
    const incoming = makeTempDir('teka-gap6-idem-in-');
    const archive = makeTempDir('teka-gap6-idem-arc-');

    const idemTif = path.join(incoming, 'idem.tif');
    await writePatternTiff(idemTif, 1000, 750, 31);

    const archivedIdemMaster = path.join(
      archive,
      '2026',
      'idem-work',
      'idem-work_master',
      'idem-work_master_wall.tif',
    );
    fs.mkdirSync(path.dirname(archivedIdemMaster), { recursive: true });
    fs.copyFileSync(idemTif, archivedIdemMaster);

    const archivedIdemWeb = path.join(archive, '2026', 'idem-work', 'idem-work_web_wall.jpg');
    await writeDownscaledJpeg(idemTif, archivedIdemWeb, 400, 300);

    const newPng = path.join(incoming, 'new.png');
    await writePatternPng(newPng, 1000, 750, 32);

    const sameTifCard: IngestCard = {
      cardId: 'idem-card',
      baseName: 'idem',
      seq: 1,
      seriesTemplate: 'idem',
      previewFsPath: idemTif,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(idemTif, '.tif', 'master', 1000, 750)],
    };

    const newPngCard: IngestCard = {
      cardId: 'new-png-card',
      baseName: 'new',
      seq: 2,
      seriesTemplate: 'new',
      previewFsPath: newPng,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(newPng, '.png', 'master', 1000, 750)],
    };

    const artwork = makeArtwork('Idem Work');
    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          { cardId: sameTifCard.cardId, classification: 'artwork', artwork, shotVariant: 'wall' },
          { cardId: newPngCard.cardId, classification: 'artwork', artwork, shotVariant: 'wall' },
        ],
      },
      [sameTifCard, newPngCard],
    );

    expect(plan.skippedIdempotentCount).toBe(1);
    expect(plan.idempotentCardIds).toEqual([sameTifCard.cardId]);
    expect(plan.plannedCardIds).toEqual([newPngCard.cardId]);

    const newMasterOp = plan.operations.find((op) => op.sourcePath === newPng);
    const newGenOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === newMasterOp?.targetPath,
    );
    expect(path.basename(newMasterOp?.targetPath ?? '')).toBe('idem-work_master_wall_01.png');
    expect(path.basename(newGenOp?.targetPath ?? '')).toBe('idem-work_web_wall_01.jpg');
  });

  it('auto-sequences mixed-extension exhibition view cards with generated web JPEGs', async () => {
    const incoming = makeTempDir('teka-gap6-view-in-');
    const archive = makeTempDir('teka-gap6-view-arc-');

    const v1Master = path.join(incoming, 'v1.jpg');
    const v1Web = path.join(incoming, 'v1_web.jpg');
    const v2Master = path.join(incoming, 'v2.tif');

    await writePatternJpeg(v1Master, 1000, 750, 41);
    await writeDownscaledJpeg(v1Master, v1Web, 400, 300);
    await writePatternTiff(v2Master, 1000, 750, 42);

    const cards: IngestCard[] = [
      {
        cardId: 'view-1',
        baseName: 'view_1',
        seq: 1,
        seriesTemplate: 'view_#',
        previewFsPath: v1Web,
        hasJpeg: true,
        hasDerivative: true,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [
          makeCardFile(v1Master, '.jpg', 'master', 1000, 750),
          makeCardFile(v1Web, '.jpg', 'web', 400, 300),
        ],
      },
      {
        cardId: 'view-2',
        baseName: 'view_2',
        seq: 2,
        seriesTemplate: 'view_#',
        previewFsPath: v2Master,
        hasJpeg: false,
        hasDerivative: false,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [makeCardFile(v2Master, '.tif', 'master', 1000, 750)],
      },
    ];

    const plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        exhibition: {
          showKind: 'solo',
          year: '2026',
          showTitle: 'Mix Show',
          venue: 'Gallery',
          city: '',
          country: '',
          curator: '',
          photographer: 'Anna Nowak',
          credit: '',
        },
        items: [
          { cardId: 'view-1', classification: 'view', viewKind: 'install' },
          { cardId: 'view-2', classification: 'view', viewKind: 'install' },
        ],
      },
      cards,
    );

    expect(plan.failedCards ?? []).toEqual([]);

    const v1MasterOp = plan.operations.find((op) => op.sourcePath === v1Master);
    const v1WebOp = plan.operations.find((op) => op.sourcePath === v1Web);
    expect(path.basename(v1MasterOp?.targetPath ?? '')).toBe('26_mix-show_install_01_master.jpg');
    expect(path.basename(v1WebOp?.targetPath ?? '')).toBe('26_mix-show_install_01_web.jpg');

    const v2MasterOp = plan.operations.find((op) => op.sourcePath === v2Master);
    const v2GenOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === v2MasterOp?.targetPath,
    );
    expect(path.basename(v2MasterOp?.targetPath ?? '')).toBe('26_mix-show_install_02_master.tif');
    expect(path.basename(v2GenOp?.targetPath ?? '')).toBe('26_mix-show_install_02_web.jpg');
  });

  it('matches the untitled stem for a generated web JPEG when artwork title is empty', async () => {
    const incoming = makeTempDir('teka-gap6-untitled-in-');
    const archive = makeTempDir('teka-gap6-untitled-arc-');

    const untitledTif = path.join(incoming, 'untitled.tif');
    await writePatternTiff(untitledTif, 1000, 750, 51);

    const card: IngestCard = {
      cardId: 'untitled-card',
      baseName: 'untitled',
      seq: 1,
      seriesTemplate: 'untitled',
      previewFsPath: untitledTif,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(untitledTif, '.tif', 'master', 1000, 750)],
    };

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          {
            cardId: 'untitled-card',
            classification: 'artwork',
            artwork: makeArtwork(''),
            shotVariant: 'wall',
          },
        ],
      },
      [card],
      [],
      { now: () => '2026-05-04T10:00:00.000Z' },
    );

    const masterOp = plan.operations.find((op) => op.sourcePath === untitledTif);
    const genOp = plan.operations.find(
      (op) => op.action === 'generate_jpeg' && op.sourcePath === masterOp?.targetPath,
    );
    expect(masterOp?.targetPath.endsWith('untitled-(2026-05-04)-01_master_wall.tif')).toBe(true);
    expect(genOp?.targetPath.endsWith('untitled-(2026-05-04)-01_web_wall.jpg')).toBe(true);
  });
});

describe('GAP-8: per-card path validation and staging failure isolation', () => {
  const makeCardFile = (
    fsPath: string,
    ext: string,
    role: 'master' | 'web',
    width: number,
    height: number,
  ): IngestCardFile => ({
    rawFsPath: fsPath,
    fileNameNfc: path.basename(fsPath),
    extension: ext,
    mediaFamily: 'raster',
    pixelWidth: width,
    pixelHeight: height,
    stSize: fs.statSync(fsPath).size,
    stMtimeMs: fs.statSync(fsPath).mtimeMs,
    isDataless: false,
    imageRole: role,
    verdict: 'verified',
    qualityHint: role === 'master' ? 'high' : 'low',
    reducedCopy: false,
    variantLabel: null,
    flags: [],
  });

  const makeArtwork = (title: string, invNo = 'ART-2026-0001'): ArtworkObjectEntry => ({
    invNo,
    title,
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'Oil on canvas',
    heightCm: null,
    widthCm: null,
    depthCm: null,
    dimensionsRaw: null,
    copyright: null,
  });

  it(
    'isolates per-card destination path validation failures during planImport, commits valid shots, and resumes cleanly',
    async () => {
      const delivery = makeTempDir('teka-gap8-path-delivery-');
      const vault = makeTempDir('teka-gap8-path-vault-');

      for (const [idx, name] of ['shot_001', 'shot_002', 'shot_003'].entries()) {
        const master = path.join(delivery, 'hr', `${name}.tif`);
        await writePatternTiff(master, 900, 675, 60 + idx);
        await writeDownscaledJpeg(master, path.join(delivery, 'web', `${name}.jpg`), 360, 270);
      }

      const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, delivery, 'folder');
      setStage(importsRoot, id, 'summary');
      setStage(importsRoot, id, 'copy');
      await confirmImport(importsRoot, id);
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards).toHaveLength(3);
      const card1 = cards.find((c) => c.seq === 1);
      const card2 = cards.find((c) => c.seq === 2);
      const card3 = cards.find((c) => c.seq === 3);
      if (!card1 || !card2 || !card3) {
        throw new Error(`Expected 3 sequenced cards, got: ${cards.map((c) => c.baseName).join(', ')}`);
      }

      for (const card of [card1, card2, card3]) {
        decideShot(importsRoot, id, card.cardId, 'artwork');
      }
      describeShot(importsRoot, id, card1.cardId, { workTitle: 'Valid First', shotVariant: 'wall' });
      // Windows-reserved folder segment (`CON`) triggers per-card validateDestinationPaths failure.
      describeShot(importsRoot, id, card2.cardId, { workTitle: 'CON', shotVariant: 'wall' });
      describeShot(importsRoot, id, card3.cardId, { workTitle: 'Valid Third', shotVariant: 'wall' });
      setStage(importsRoot, id, 'describe');

      const planned1 = await planImport(importsRoot, id);
      expect(planned1.summary.validationValid).toBe(true);
      expect(planned1.summary.artworks).toBe(2);
      expect(planned1.summary.willWrite).toBe(4);
      expect(planned1.summary.failedCards).toHaveLength(1);
      expect(planned1.summary.failedCards?.[0].cardId).toBe(card2.cardId);
      expect(planned1.summary.failedCards?.[0].baseName).toBe(card2.baseName);
      expect(planned1.summary.failedCards?.[0].reason).toMatch(/Windows reserved device name/i);
      expect(canCommitPlan(planned1.summary)).toBe(true);

      const commit1 = await commitImport(importsRoot, id, planned1.planId);
      expect(commit1.filesWritten).toBe(4);
      expect(commit1.partial).toBe(true);
      expect(commit1.committedShots).toBe(2);
      expect(commit1.remainingShots).toBe(1);
      expect(commit1.failedCards).toEqual(planned1.summary.failedCards);

      const archivedAfterPass1 = archiveFiles(vault);
      expect(archivedAfterPass1).toHaveLength(4);
      expect(archivedAfterPass1.some((f) => /\/con(\/|$)/i.test(f))).toBe(false);

      const afterPass1 = getSession(importsRoot, id);
      expect(afterPass1.stage).toBe('describe');
      expect(typeof afterPass1.shots[card1.cardId]?.committedAt).toBe('string');
      expect(typeof afterPass1.shots[card3.cardId]?.committedAt).toBe('string');
      expect(afterPass1.shots[card2.cardId]?.committedAt).toBeUndefined();
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(true);
      await expect(cleanupEditedCopies(importsRoot, id)).rejects.toThrow(ImportRefusalError);

      const snapshotsBeforePass2 = new Map<string, FileSnapshot>();
      for (const file of archivedAfterPass1) {
        snapshotsBeforePass2.set(file, await snapshotArchivedFile(file));
      }

      describeShot(importsRoot, id, card2.cardId, { workTitle: 'Fixed Second', shotVariant: 'wall' });
      const planned2 = await planImport(importsRoot, id);
      expect(planned2.summary.validationValid).toBe(true);
      expect(planned2.summary.artworks).toBe(1);
      expect(planned2.summary.willWrite).toBe(2);
      expect(planned2.summary.failedCards).toEqual([]);

      const commit2 = await commitImport(importsRoot, id, planned2.planId);
      expect(commit2.filesWritten).toBe(2);
      expect(commit2.partial).toBe(false);
      expect(commit2.committedShots).toBe(1);
      expect(commit2.remainingShots).toBe(0);
      expect(commit2.failedCards).toEqual([]);
      expect(getSession(importsRoot, id).stage).toBe('committed');
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(false);
      expect(archiveFiles(vault)).toHaveLength(6);

      for (const [file, before] of snapshotsBeforePass2.entries()) {
        const after = await snapshotArchivedFile(file);
        expect(after.size).toBe(before.size);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(after.sha256).toBe(before.sha256);
        expect(after.instanceId).toEqual(before.instanceId);
        expect(after.history).toEqual(before.history);
      }
    },
    600000,
  );

  it('isolates over-long destination paths (>244 chars) in planIngest and omits orphaned exhibition text ops when all cards fail', async () => {
    const incoming = makeTempDir('teka-gap8-maxlen-in-');
    // Fixed archive path length whatever TMPDIR is (macOS: /var/folders/...), so that only the
    // long card crosses the 244-char limit.
    const archiveBase = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'teka-gap8-'));
    tmpDirs.push(archiveBase);
    const archive = path.join(archiveBase, 'a'.repeat(182 - archiveBase.length - 1));
    fs.mkdirSync(archive, { recursive: true });

    const shortTif = path.join(incoming, 'short.tif');
    const longTif = path.join(incoming, 'long.tif');
    await writePatternTiff(shortTif, 800, 600, 71);
    await writePatternTiff(longTif, 800, 600, 72);

    const shortCard: IngestCard = {
      cardId: 'short-card',
      baseName: 'short',
      seq: 1,
      seriesTemplate: 'short',
      previewFsPath: shortTif,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(shortTif, '.tif', 'master', 800, 600)],
    };
    const longCard: IngestCard = {
      cardId: 'long-card',
      baseName: 'long',
      seq: 2,
      seriesTemplate: 'long',
      previewFsPath: longTif,
      hasJpeg: false,
      hasDerivative: false,
      hasMaster: true,
      hasRaw: false,
      flags: [],
      files: [makeCardFile(longTif, '.tif', 'master', 800, 600)],
    };

    const longTitle = 'x'.repeat(60);
    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        items: [
          {
            cardId: 'short-card',
            classification: 'artwork',
            artwork: makeArtwork('Ok', 'ART-2026-0101'),
            shotVariant: 'wall',
          },
          {
            cardId: 'long-card',
            classification: 'artwork',
            artwork: makeArtwork(longTitle, 'ART-2026-0102'),
            shotVariant: 'wall',
          },
        ],
      },
      [shortCard, longCard],
    );

    expect(plan.validation.valid).toBe(true);
    expect(plan.plannedCardIds).toEqual(['short-card']);
    expect(plan.failedCards).toHaveLength(1);
    expect(plan.failedCards?.[0].cardId).toBe('long-card');
    expect(plan.failedCards?.[0].reason).toMatch(/exceeds 244 chars/i);
    expect(plan.operations.length).toBeGreaterThan(0);
    expect(
      plan.operations.every(
        (op) => op.cardId === 'short-card' && op.cardBaseName === 'short',
      ),
    ).toBe(true);

    const allBadPlan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: incoming,
        targetArchiveRoot: archive,
        exhibition: {
          showKind: 'solo',
          year: '2026',
          venue: 'Gallery',
          showTitle: 'Show',
          openingDate: '2026-05-01',
          city: 'Warsaw',
          country: 'Poland',
          curator: '',
          photographer: 'Anna Nowak',
          credit: '',
          exhibitionText: 'Curatorial essay.',
        },
        items: [
          {
            cardId: 'long-card',
            classification: 'artwork',
            artwork: makeArtwork(longTitle, 'ART-2026-0102'),
            shotVariant: 'wall',
          },
        ],
      },
      [longCard],
    );

    expect(allBadPlan.operations).toEqual([]);
    expect(allBadPlan.plannedCardIds).toEqual([]);
    expect(allBadPlan.validation.valid).toBe(true);
    expect(allBadPlan.failedCards).toHaveLength(1);
    expect(allBadPlan.failedCards?.[0].cardId).toBe('long-card');
  });

  it(
    'isolates per-card Phase 1 staging failures during commitImport with intra-card rollback and resumes cleanly',
    async () => {
      const delivery = makeTempDir('teka-gap8-stage-delivery-');
      const vault = makeTempDir('teka-gap8-stage-vault-');

      for (const [idx, name] of ['shot_001', 'shot_002', 'shot_003'].entries()) {
        const master = path.join(delivery, 'hr', `${name}.tif`);
        await writePatternTiff(master, 900, 675, 80 + idx);
        await writeDownscaledJpeg(master, path.join(delivery, 'web', `${name}.jpg`), 360, 270);
      }

      const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
      const sessionDir = path.join(importsRoot, record.folderName);
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, delivery, 'folder');
      setStage(importsRoot, id, 'summary');
      setStage(importsRoot, id, 'copy');
      await confirmImport(importsRoot, id);
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards).toHaveLength(3);
      const card1 = cards.find((c) => c.seq === 1);
      const card2 = cards.find((c) => c.seq === 2);
      const card3 = cards.find((c) => c.seq === 3);
      if (!card1 || !card2 || !card3) {
        throw new Error(`Expected 3 sequenced cards, got: ${cards.map((c) => c.baseName).join(', ')}`);
      }

      for (const card of [card1, card2, card3]) {
        decideShot(importsRoot, id, card.cardId, 'artwork');
      }
      describeShot(importsRoot, id, card1.cardId, { workTitle: 'First Piece', shotVariant: 'wall' });
      describeShot(importsRoot, id, card2.cardId, { workTitle: 'Second Piece', shotVariant: 'wall' });
      describeShot(importsRoot, id, card3.cardId, { workTitle: 'Third Piece', shotVariant: 'wall' });
      setStage(importsRoot, id, 'describe');

      const planned1 = await planImport(importsRoot, id);
      expect(planned1.summary.failedCards).toEqual([]);
      expect(planned1.summary.willWrite).toBe(6);

      const storedPlan1 = getPlannedImport(planned1.planId);
      if (!storedPlan1) throw new Error('Expected stored plan');
      const card2Ops = storedPlan1.operations.filter((op) => op.cardId === card2.cardId);
      expect(card2Ops).toHaveLength(2);
      // Master op stages first and succeeds; web op stages second and fails -> proves intra-card rollback.
      expect(card2Ops[0].imageRole).toBe('master');
      expect(card2Ops[1].imageRole).toBe('web');

      const shot2WebPath = card2Ops[1].sourcePath;
      if (!shot2WebPath) throw new Error('Expected sourcePath on Shot 2 web op');
      const originalShot2WebBytes = fs.readFileSync(shot2WebPath);
      fs.writeFileSync(shot2WebPath, Buffer.from('corrupt-jpeg-payload'));

      const commit1 = await commitImport(importsRoot, id, planned1.planId);
      expect(commit1.filesWritten).toBe(4);
      expect(commit1.partial).toBe(true);
      expect(commit1.committedShots).toBe(2);
      expect(commit1.remainingShots).toBe(1);
      expect(commit1.failedCards).toHaveLength(1);
      expect(commit1.failedCards?.[0].cardId).toBe(card2.cardId);
      expect(commit1.failedCards?.[0].baseName).toBe(card2.baseName);
      expect(commit1.failedCards?.[0].reason).toMatch(
        new RegExp(path.basename(shot2WebPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      );
      expect(commit1.summary.failedCards).toEqual(commit1.failedCards);

      const report1 = JSON.parse(
        fs.readFileSync(path.join(sessionDir, IMPORT_REPORT_FILE), 'utf8'),
      ) as {
        partial: boolean;
        committedShots: number;
        remainingShots: number;
        failedCards: Array<{ cardId: string; baseName: string; reason: string }>;
      };
      expect(report1.partial).toBe(true);
      expect(report1.committedShots).toBe(2);
      expect(report1.remainingShots).toBe(1);
      expect(report1.failedCards).toEqual(commit1.failedCards);

      const archivedAfterPass1 = archiveFiles(vault);
      expect(archivedAfterPass1).toHaveLength(4);
      expect(archivedAfterPass1.some((f) => f.includes('second-piece'))).toBe(false);

      const afterPass1 = getSession(importsRoot, id);
      expect(afterPass1.stage).toBe('describe');
      expect(typeof afterPass1.shots[card1.cardId]?.committedAt).toBe('string');
      expect(typeof afterPass1.shots[card3.cardId]?.committedAt).toBe('string');
      expect(afterPass1.shots[card2.cardId]?.committedAt).toBeUndefined();
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(true);
      await expect(cleanupEditedCopies(importsRoot, id)).rejects.toThrow(ImportRefusalError);

      const snapshotsBeforePass2 = new Map<string, FileSnapshot>();
      for (const file of archivedAfterPass1) {
        snapshotsBeforePass2.set(file, await snapshotArchivedFile(file));
      }

      // Restore Shot 2's valid web JPEG, re-plan, and resume to completion.
      fs.writeFileSync(shot2WebPath, originalShot2WebBytes);
      const planned2 = await planImport(importsRoot, id);
      expect(planned2.summary.artworks).toBe(1);
      expect(planned2.summary.willWrite).toBe(2);
      expect(planned2.summary.failedCards).toEqual([]);

      const commit2 = await commitImport(importsRoot, id, planned2.planId);
      expect(commit2.filesWritten).toBe(2);
      expect(commit2.partial).toBe(false);
      expect(commit2.committedShots).toBe(1);
      expect(commit2.remainingShots).toBe(0);
      expect(commit2.failedCards).toEqual([]);

      const archivedAfterPass2 = archiveFiles(vault);
      expect(archivedAfterPass2).toHaveLength(6);
      expect(
        archivedAfterPass2.some((f) => path.basename(f) === 'second-piece_master_wall.tif'),
      ).toBe(true);
      expect(
        archivedAfterPass2.some((f) => path.basename(f) === 'second-piece_web_wall.jpg'),
      ).toBe(true);
      expect(getSession(importsRoot, id).stage).toBe('committed');
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(false);

      for (const [file, before] of snapshotsBeforePass2.entries()) {
        const after = await snapshotArchivedFile(file);
        expect(after.size).toBe(before.size);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(after.sha256).toBe(before.sha256);
        expect(after.instanceId).toEqual(before.instanceId);
        expect(after.history).toEqual(before.history);
      }
    },
    600000,
  );

  it(
    'returns a partial zero-write result at stage describe and suppresses orphaned non-card texts when all cards fail staging',
    async () => {
      const delivery = makeTempDir('teka-gap8-allstage-delivery-');
      const vault = makeTempDir('teka-gap8-allstage-vault-');
      const cache = makeTempDir('teka-gap8-allstage-cache-');

      await writePatternTiff(path.join(delivery, 'shot_001.tif'), 800, 600, 91);

      const record = createSession({ vault, branch: 'event', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, delivery, 'folder');
      setStage(importsRoot, id, 'summary');
      setStage(importsRoot, id, 'copy');
      await confirmImport(importsRoot, id);
      fs.writeFileSync(
        path.join(importsRoot, record.folderName, 'edited', 'notes.md'),
        '# Gallery notes\n',
      );
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards).toHaveLength(1);
      const card = cards[0];
      decideShot(importsRoot, id, card.cardId, 'artwork');
      describeShot(importsRoot, id, card.cardId, { workTitle: 'Sole Shot', shotVariant: 'wall' });
      setStage(importsRoot, id, 'describe');

      const planned = await planImport(importsRoot, id);
      expect(planned.summary.willWrite).toBe(3); // master + generated web + accompanying notes.md
      const storedPlan = getPlannedImport(planned.planId);
      if (!storedPlan) throw new Error('Expected stored plan');
      const masterOp = storedPlan.operations.find(
        (op) => op.cardId === card.cardId && op.imageRole === 'master',
      );
      if (!masterOp?.sourcePath) throw new Error('Expected master sourcePath');
      fs.writeFileSync(masterOp.sourcePath, Buffer.from('corrupt-tiff-payload'));

      const commitRes = await commitImport(importsRoot, id, planned.planId);
      expect(commitRes.filesWritten).toBe(0);
      expect(commitRes.partial).toBe(true);
      expect(commitRes.committedShots).toBe(0);
      expect(commitRes.remainingShots).toBe(1);
      expect(commitRes.failedCards).toHaveLength(1);
      expect(commitRes.failedCards?.[0].cardId).toBe(card.cardId);
      expect(archiveFiles(vault)).toEqual([]);

      const sessionAfter = getSession(importsRoot, id);
      expect(sessionAfter.stage).toBe('describe');
      expect(sessionAfter.shots[card.cardId]?.committedAt).toBeUndefined();
      expect(listResumable(importsRoot).some((entry) => entry.id === id)).toBe(true);

      // Direct executeIngestPlan check with exhibitionText write_text op: zero texts written when all cards fail staging.
      const directIncoming = makeTempDir('teka-gap8-direct-in-');
      const directArchive = makeTempDir('teka-gap8-direct-arc-');
      const badMaster = path.join(directIncoming, 'bad.tif');
      await writePatternTiff(badMaster, 640, 480, 92);
      const badCard: IngestCard = {
        cardId: 'direct-bad-card',
        baseName: 'bad',
        seq: 1,
        seriesTemplate: 'bad',
        previewFsPath: badMaster,
        hasJpeg: false,
        hasDerivative: false,
        hasMaster: true,
        hasRaw: false,
        flags: [],
        files: [makeCardFile(badMaster, '.tif', 'master', 640, 480)],
      };
      const directPlan = await planIngest(
        {
          branch: 'exhibition',
          inputFolder: directIncoming,
          targetArchiveRoot: directArchive,
          exhibition: {
            showKind: 'solo',
            year: '2026',
            venue: 'Gallery',
            showTitle: 'Show',
            openingDate: '2026-05-01',
            city: 'Warsaw',
            country: 'Poland',
            curator: '',
            photographer: 'Anna Nowak',
            credit: '',
            exhibitionText: 'Curatorial essay.',
          },
          items: [
            {
              cardId: 'direct-bad-card',
              classification: 'artwork',
              artwork: makeArtwork('Direct Fail', 'ART-2026-0200'),
              shotVariant: 'wall',
            },
          ],
        },
        [badCard],
      );
      fs.writeFileSync(badMaster, Buffer.from('corrupt-tiff'));
      const directExec = await executeIngestPlan(directPlan, {
        platform: createDefaultPlatformAdapter({ cacheBaseDirOverride: cache }),
        exiftool,
        stagingRootDir: path.join(cache, 'staging'),
      });
      expect(directExec.filesWritten).toBe(0);
      expect(directExec.textsWritten).toBe(0);
      expect(directExec.committedCardIds).toEqual([]);
      expect(directExec.failedCards).toHaveLength(1);
      expect(directExec.failedCards?.[0].cardId).toBe('direct-bad-card');
      expect(fs.readdirSync(directArchive)).toEqual([]);
    },
    600000,
  );
});
