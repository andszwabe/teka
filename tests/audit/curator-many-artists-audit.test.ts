import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  exportDestinationPack,
  exportInventoryCsv,
  exportSharePackFolder,
  exportSharePackZip,
} from '../../src/core/export/exporter';
import { runImportCommand } from '../../src/core/import-session/commands';
import type { ImportResult, SessionRecord } from '../../src/core/import-session/types';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { composeDeck } from '../../src/core/portfolio/compose';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import { loadPortfolio } from '../../src/core/portfolio/store';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { planWebsiteKit, renderWebsiteKit } from '../../src/core/website/kit';
import { summarizeWebsiteKit } from '../../src/core/website/summary';
import { collectCatalogueInput } from '../../src/electron/portfolio/catalogue-input';
import { deriveEventComposition } from '../../src/shared/event-participants';
import type { ImportContext } from '../../src/shared/import-context';
import {
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  ArtworkObjectEntry,
  BatchIngestDefaults,
  IngestItemDecision,
  IngestRequest,
} from '../../src/shared/types';
import { generatedPixels } from '../fixtures/generated-images';

/**
 * F-014 — Synthetic audit harness for many artists under one curator.
 *
 * Strictly privacy-safe and fictional:
 *   - Vault owner / curator: Soren Lind (creates 0 artworks, curates exhibitions, writes texts)
 *   - Artist 1: Alex Novak (painter, distinct person #1)
 *   - Artist 2: Alex Novak (ceramicist, distinct person #2 sharing the exact name)
 *   - Artist 3: Mira Valen (both artist and curator)
 *   - Venue: Example Gallery
 *
 * Exercises the real TEKA import, People, Events, Portfolio, and export paths against
 * deterministic generated JPEGs and markdown texts in a temporary directory.
 * Proves that all delivery folders and curator texts remain byte-identical before and after.
 */

const FIXED_TIME = new Date('2026-05-02T09:00:00.000Z');
const SESSION_DATE_ISO = '2026-05-02T09:00:00.000Z';
const FULL = { width: 480, height: 360 } as const;
const WEB = { width: 240, height: 180 } as const;

export interface ManifestEntry {
  relativePath: string;
  size: number;
  sha256: string;
}

interface SyntheticCorpus {
  deliveriesRoot: string;
  curatorTextsRoot: string;
  d1AlexA: string;
  d2AlexAResend: string;
  d3AlexB: string;
  d4Mira: string;
  d5SharedGround: string;
  curatorTexts: Record<string, string>;
}

interface AuditSummary {
  vaultRole: string;
  vaultArtistProfileName: string;
  vaultArtistInfoName: string;
  importSessionCopiedStudioNote: boolean;
  importSessionHasPerCardCreator: boolean;
  creditStampsCuratorName: string | null;
  copyrightStampsCuratorName: string | null;
  resendBlueHorizonIdempotent: boolean;
  resendStudyCreatesSuffixSibling: boolean;
  resendStudyTargetFile: string | null;
  crossArtistTitleDraftMerged: boolean;
  crossArtistCollisionCode: string | null;
  crossArtistWithoutInvNoMerged: boolean;
  jointWorkCreatorsAfterIngest: string[];
  singleArtistShowComposition: string;
  peopleCount: number;
  peopleFirstIsSelf: boolean;
  peopleFirstName: string;
  peopleFirstRoles: string[];
  peopleFirstArtworkCount: number;
  alexNovakPeopleRows: number;
  alexNovakMergedArtworkTitles: string[];
  miraValenRoles: string[];
  sharedGroundParticipantCount: number;
  sharedGroundCurators: string[];
  sharedGroundInFolderTextNames: string[];
  standaloneCuratorTextsInOther: string[];
  dualArtistTextInEventTexts: boolean;
  portfolioSnapshotArtistName: string;
  portfolioSnapshotWorkCount: number;
  portfolioDeckWorkSlidesWithCreatorText: number;
  inventoryCsvHasCreatorColumn: boolean;
  inventoryCsvRowCount: number;
  packCaptionsHeader: string;
  packIncludesDualArtistText: boolean;
  shareFolderFilesCopied: number;
  shareZipFilesAdded: number;
  websiteKitArtistName: string;
  websiteKitMissingArtistName: boolean;
  websiteKitWorkPageIncludesArtist: boolean;
  websiteKitIncludesAnyCuratorText: boolean;
}

interface AuditRunResult {
  manifestBefore: ManifestEntry[];
  manifestAfter: ManifestEntry[];
  summary: AuditSummary;
}

function dataOf<T>(result: ImportResult<unknown>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.message}`);
  return result.data as T;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function walkFiles(rootDir: string, currentDir = rootDir, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) walkFiles(rootDir, full, acc);
    else if (entry.isFile()) acc.push(full);
  }
  return acc;
}

function computeManifest(baseRoot: string): ManifestEntry[] {
  const roots = [path.join(baseRoot, 'deliveries'), path.join(baseRoot, 'curator-texts')];
  const entries: ManifestEntry[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const filePath of walkFiles(root)) {
      const stat = fs.statSync(filePath);
      const relativePath = path.relative(baseRoot, filePath).split(path.sep).join('/');
      entries.push({
        relativePath,
        size: stat.size,
        sha256: sha256File(filePath),
      });
    }
  }
  return entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

async function writeSyntheticJpeg(
  filePath: string,
  seed: number,
  options: { width: number; height: number; retouched?: boolean; quality?: number },
): Promise<void> {
  const source = generatedPixels(seed, FULL.width, FULL.height);
  let image = sharp(source.data, {
    raw: { width: source.width, height: source.height, channels: 3 },
  });
  if (options.retouched) {
    image = image.linear(0.95, 6);
  }
  if (options.width !== FULL.width || options.height !== FULL.height) {
    image = image.resize(options.width, options.height, { fit: 'fill' });
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    await image.jpeg({ quality: options.quality ?? 90 }).toBuffer(),
  );
  fs.utimesSync(filePath, FIXED_TIME, FIXED_TIME);
}

function writeSyntheticText(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  fs.utimesSync(filePath, FIXED_TIME, FIXED_TIME);
}

async function buildSyntheticDeliveries(rootDir: string): Promise<SyntheticCorpus> {
  const deliveriesRoot = path.join(rootDir, 'deliveries');
  const curatorTextsRoot = path.join(rootDir, 'curator-texts');

  const d1AlexA = path.join(deliveriesRoot, '01-alex-novak-a-studio');
  const d2AlexAResend = path.join(deliveriesRoot, '02-alex-novak-a-resend');
  const d3AlexB = path.join(deliveriesRoot, '03-alex-novak-b-studio');
  const d4Mira = path.join(deliveriesRoot, '04-mira-valen-studio');
  const d5SharedGround = path.join(deliveriesRoot, '05-shared-ground-exhibition');

  // Delivery 1: Alex Novak #1 (painter)
  await writeSyntheticJpeg(path.join(d1AlexA, 'blue-horizon_master.jpg'), 101, FULL);
  await writeSyntheticJpeg(path.join(d1AlexA, 'blue-horizon_web.jpg'), 101, WEB);
  await writeSyntheticJpeg(path.join(d1AlexA, 'study_a.jpg'), 102, FULL);
  writeSyntheticText(
    path.join(d1AlexA, 'artist-studio-note.md'),
    '# Studio Note — Alex Novak (Painter)\n\nNotes delivered with the first studio batch.\n',
  );

  // Delivery 2: updated resend of Delivery 1 (byte-identical Blue Horizon, retouched Study, new Red Interval)
  await writeSyntheticJpeg(path.join(d2AlexAResend, 'blue-horizon_master.jpg'), 101, FULL);
  await writeSyntheticJpeg(path.join(d2AlexAResend, 'blue-horizon_web.jpg'), 101, WEB);
  await writeSyntheticJpeg(path.join(d2AlexAResend, 'study_a.jpg'), 102, {
    ...FULL,
    retouched: true,
  });
  await writeSyntheticJpeg(path.join(d2AlexAResend, 'red-interval.jpg'), 103, FULL);

  // Delivery 3: Alex Novak #2 (ceramicist sharing the exact name "Alex Novak")
  await writeSyntheticJpeg(path.join(d3AlexB, 'clay-vessel.jpg'), 201, FULL);
  await writeSyntheticJpeg(path.join(d3AlexB, 'study_b.jpg'), 202, FULL);

  // Delivery 4: Mira Valen (both artist and curator)
  await writeSyntheticJpeg(path.join(d4Mira, 'paper-fold-i.jpg'), 301, FULL);
  await writeSyntheticJpeg(path.join(d4Mira, 'paper-fold-ii.jpg'), 302, FULL);

  // Delivery 5: Shared Ground group exhibition at Example Gallery
  await writeSyntheticJpeg(path.join(d5SharedGround, 'install-01.jpg'), 401, FULL);
  await writeSyntheticJpeg(path.join(d5SharedGround, 'install-02.jpg'), 402, FULL);
  writeSyntheticText(
    path.join(d5SharedGround, 'shared-ground-essay.md'),
    '# Shared Ground — Exhibition Essay\n\nAuthor: Soren Lind\n\nGroup show documentation text.\n',
  );

  // Six curator texts (read-only source folder hashed in manifest)
  const curatorTexts: Record<string, string> = {
    '01-soren-lind-shared-ground-essay.md':
      '# Shared Ground\n\nAuthor: Soren Lind\n\nCuratorial essay for the group exhibition at Example Gallery.\n',
    '02-mira-valen-two-artists-essay.md':
      '# Two Practices in Conversation\n\nAuthor: Mira Valen\n\nSubjects: Alex Novak (painter), Mira Valen\n\nA comparative curator text covering two artists.\n',
    '03-soren-lind-alex-novak-a-note.md':
      '# Alex Novak — Paintings (2025)\n\nAuthor: Soren Lind\n\nMonograph note on the painter Alex Novak.\n',
    '04-soren-lind-alex-novak-b-note.md':
      '# Alex Novak — Ceramics (2025)\n\nAuthor: Soren Lind\n\nMonograph note on the ceramicist Alex Novak.\n',
    '05-soren-lind-mira-valen-bio.md':
      '# Mira Valen — Curatorial Bio\n\nAuthor: Soren Lind\n\nArtist and curator working across paper and exhibition-making.\n',
    '06-soren-lind-shared-ground-press-release.md':
      '# Press Release — Shared Ground\n\nAuthor: Soren Lind\n\nExample Gallery presents works by Alex Novak (painter), Alex Novak (ceramicist), and Mira Valen.\n',
  };
  for (const [name, content] of Object.entries(curatorTexts)) {
    writeSyntheticText(path.join(curatorTextsRoot, name), content);
  }

  return {
    deliveriesRoot,
    curatorTextsRoot,
    d1AlexA,
    d2AlexAResend,
    d3AlexB,
    d4Mira,
    d5SharedGround,
    curatorTexts,
  };
}

function makeArtwork(params: {
  invNo?: string;
  title: string;
  creator: string;
  creators?: string[];
  year: string;
  medium: string;
  heightCm: number;
  widthCm: number;
  depthCm?: number | null;
}): ArtworkObjectEntry {
  const depthCm = params.depthCm ?? null;
  const dims =
    depthCm !== null
      ? `${params.heightCm} × ${params.widthCm} × ${depthCm} cm`
      : `${params.heightCm} × ${params.widthCm} cm`;
  return {
    invNo: params.invNo ?? '',
    title: params.title,
    creator: params.creator,
    ...(params.creators ? { creators: params.creators } : {}),
    year: params.year,
    medium: params.medium,
    media: [params.medium],
    artworkType: 'painting',
    artworkTypes: ['painting'],
    heightCm: params.heightCm,
    widthCm: params.widthCm,
    depthCm,
    dimensionsRaw: dims,
    copyright: null,
  };
}

function findCardByFileSubstring(
  cards: Awaited<ReturnType<typeof scanIncomingFolder>>,
  needle: string,
) {
  const card = cards.find((c) =>
    c.files.some((f) => f.fileNameNfc.toLowerCase().includes(needle.toLowerCase())),
  );
  if (!card) throw new Error(`Expected card matching "${needle}"`);
  return card;
}

function studioImportContext(artistName: string): ImportContext {
  return {
    captureType: 'studio',
    photographer: 'Studio Camera',
    eventName: '',
    credit: '',
    year: '2025',
    venue: '',
    city: 'Example City',
    country: 'Example Country',
    curator: [],
    untitledWord: 'untitled',
    withArtists: [],
    artistName,
  };
}

async function runCuratorAudit(workRoot: string): Promise<AuditRunResult> {
  const corpus = await buildSyntheticDeliveries(workRoot);
  const manifestBefore = computeManifest(workRoot);

  const platform = createDefaultPlatformAdapter();
  const exiftool = new PersistentExifToolEngine();
  const archive = new ArchiveService(platform, exiftool);
  const stagingRootDir = path.join(workRoot, 'staging');
  const exportDir = path.join(workRoot, 'exports');
  fs.mkdirSync(stagingRootDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });

  // Use a separate vault for the headless import-session check so the main vault stays clean.
  const sessionVaultDir = path.join(workRoot, 'session-vault');
  fs.mkdirSync(sessionVaultDir, { recursive: true });
  const vaultParentDir = path.join(workRoot, 'vaults');
  fs.mkdirSync(vaultParentDir, { recursive: true });

  try {
    // 1. Headless import-session flow on Delivery 1
    const importsRoot = path.join(sessionVaultDir, 'imports');
    const created = dataOf<SessionRecord>(
      await runImportCommand('create', {
        vault: sessionVaultDir,
        branch: 'studio',
        context: studioImportContext('Soren Lind'),
        dateIso: SESSION_DATE_ISO,
      }),
    );
    const runCmd = async <T>(verb: string, args: Record<string, unknown> = {}): Promise<T> =>
      dataOf<T>(await runImportCommand(verb, { importsRoot, sessionId: created.id, ...args }));

    await runCmd('setStage', { to: 'context' });
    await runCmd('setStage', { to: 'source' });
    await runCmd('setSource', { sourcePath: corpus.d1AlexA, kind: 'folder' });
    await runCmd('setStage', { to: 'summary' });
    await runCmd('confirm');
    await runCmd('setStage', { to: 'copy' });
    await runCmd('setStage', { to: 'classify' });
    const sessionCards = await runCmd<Array<{ cardId: string; baseName: string }>>('cards');
    const sessionDir = path.join(importsRoot, created.folderName);
    const importSessionCopiedStudioNote = fs.existsSync(
      path.join(sessionDir, 'edited', 'artist-studio-note.md'),
    );
    for (const card of sessionCards) {
      await runCmd('decideShot', { cardId: card.cardId, cls: 'artwork' });
    }
    await runCmd('setStage', { to: 'describe' });
    for (const card of sessionCards) {
      await runCmd('describeShot', {
        cardId: card.cardId,
        patch: {
          workTitle: card.baseName.includes('blue') ? 'Blue Horizon' : 'Study',
          year: '2025',
        },
      });
    }
    const { planId } = await runCmd<{ planId: string }>('plan');
    await runCmd('commit', { planId });
    const sampleDraft: CardDraft = createInitialCardDraft(createDefaultBatchDefaults());
    const importSessionHasPerCardCreator = 'creator' in sampleDraft || 'creators' in sampleDraft;

    // 2. Create curator vault via ArchiveService.createVault
    const vaultResult = await archive.createVault({
      parentFolder: vaultParentDir,
      name: { firstName: 'Soren', secondName: '', surname: 'Lind', pseudonym: '' },
      role: 'curator',
      displayName: 'Soren Lind',
      defaultCreditLine: '© {artist}',
      defaultCopyright: '© {artist}, {year}',
      mainLanguage: 'en',
      secondLanguage: null,
    });
    const vaultRoot = vaultResult.vault.path;
    const vaultRole = archive.getUserProfile().role;
    const vaultArtistProfileName = archive.getArtistProfile().artistName;
    const vaultArtistInfoName = archive.getArtistInfo().info.name;

    const curatorBatchDefaults: BatchIngestDefaults = {
      ...createDefaultBatchDefaults({
        artistName: 'Soren Lind',
        defaultCreditLine: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      }),
      captureType: 'studio',
      year: '2025',
      photographer: 'Studio Camera',
      credit: '',
      creditTemplate: '© {artist}',
      city: 'Example City',
      country: 'Example Country',
    };

    const execCtx = { platform, exiftool, stagingRootDir };

    // 3. Delivery 1: Alex Novak #1 (painter)
    const d1Cards = await scanIncomingFolder(corpus.d1AlexA, platform);
    const d1Blue = findCardByFileSubstring(d1Cards, 'blue-horizon');
    const d1Study = findCardByFileSubstring(d1Cards, 'study_a');
    const d1Request: IngestRequest = {
      branch: 'studio',
      inputFolder: corpus.d1AlexA,
      targetArchiveRoot: vaultRoot,
      batchDefaults: curatorBatchDefaults,
      items: [
        {
          cardId: d1Blue.cardId,
          classification: 'artwork',
          artwork: makeArtwork({
            invNo: 'TK-25-ALEXA-BLUE',
            title: 'Blue Horizon',
            creator: 'Alex Novak',
            year: '2025',
            medium: 'oil on canvas',
            heightCm: 100,
            widthCm: 80,
          }),
          shotVariant: 'wall',
          destinations: ['portfolio', 'website'],
        },
        {
          cardId: d1Study.cardId,
          classification: 'artwork',
          artwork: makeArtwork({
            invNo: 'TK-25-ALEXA-STUDY',
            title: 'Study',
            creator: 'Alex Novak',
            year: '2025',
            medium: 'oil on linen',
            heightCm: 40,
            widthCm: 30,
          }),
          shotVariant: 'wall',
          destinations: ['portfolio', 'website'],
        },
      ],
    };
    const d1Plan = await planIngest(d1Request, d1Cards, []);
    const d1FirstMeta = d1Plan.operations.find((op) => op.metadata)?.metadata ?? null;
    const creditStampsCuratorName = d1FirstMeta?.credit ?? null;
    const copyrightStampsCuratorName = d1FirstMeta?.copyright ?? null;
    await executeIngestPlan(d1Plan, execCtx);
    await archive.rescanArchive();

    // 4. Delivery 2: Updated resend of Delivery 1
    const d2Cards = await scanIncomingFolder(corpus.d2AlexAResend, platform);
    const d2Blue = findCardByFileSubstring(d2Cards, 'blue-horizon');
    const d2Study = findCardByFileSubstring(d2Cards, 'study_a');
    const d2Red = findCardByFileSubstring(d2Cards, 'red-interval');
    const existingAfterD1 = archive.listArtworks();
    const d2Plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: corpus.d2AlexAResend,
        targetArchiveRoot: vaultRoot,
        batchDefaults: curatorBatchDefaults,
        items: [
          {
            cardId: d2Blue.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              title: 'Blue Horizon',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'oil on canvas',
              heightCm: 100,
              widthCm: 80,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
          {
            cardId: d2Study.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              title: 'Study',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'oil on linen',
              heightCm: 40,
              widthCm: 30,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
          {
            cardId: d2Red.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              invNo: 'TK-25-ALEXA-RED',
              title: 'Red Interval',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'oil on canvas',
              heightCm: 60,
              widthCm: 50,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
        ],
      },
      d2Cards,
      existingAfterD1,
    );
    const resendBlueHorizonIdempotent = d2Plan.idempotentCardIds?.includes(d2Blue.cardId) ?? false;
    const d2StudyOp = d2Plan.operations.find((op) => op.cardId === d2Study.cardId);
    const resendStudyTargetFile = d2StudyOp ? path.basename(d2StudyOp.targetPath) : null;
    const resendStudyCreatesSuffixSibling = Boolean(
      resendStudyTargetFile && /_01\./.test(resendStudyTargetFile),
    );
    await executeIngestPlan(d2Plan, execCtx);
    await archive.rescanArchive();

    // 5. Delivery 3: Alex Novak #2 (ceramicist sharing name "Alex Novak" + colliding title "Study")
    const d3Cards = await scanIncomingFolder(corpus.d3AlexB, platform);
    const d3Clay = findCardByFileSubstring(d3Cards, 'clay-vessel');
    const d3Study = findCardByFileSubstring(d3Cards, 'study_b');
    const existingAfterD2 = archive.listArtworks();

    // 5a. Draft/title-matcher layer silently merges Artist 2's "Study" onto Artist 1's invNo
    const d3StudyDraft: CardDraft = {
      ...createInitialCardDraft(curatorBatchDefaults, d3Study, 'artwork'),
      workTitle: 'Study',
      year: '2025',
      heightStr: '40',
      widthStr: '30',
    };
    const draftCandidates = buildTitleCandidates([], existingAfterD2);
    const draftDecisions = buildIngestItemDecisions(
      [d3Study],
      { [d3Study.cardId]: d3StudyDraft },
      draftCandidates,
      { ...curatorBatchDefaults, artistName: 'Alex Novak' },
    );
    const crossArtistTitleDraftMerged = draftDecisions[0]?.artwork?.invNo === 'TK-25-ALEXA-STUDY';

    // 5b. With explicit new invNo, planIngest refuses with NAME_KEY_COLLISION
    const d3CollisionPlan = await planIngest(
      {
        branch: 'studio',
        inputFolder: corpus.d3AlexB,
        targetArchiveRoot: vaultRoot,
        batchDefaults: curatorBatchDefaults,
        items: [
          {
            cardId: d3Study.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              invNo: 'TK-25-ALEXB-STUDY',
              title: 'Study',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'glazed ceramic',
              heightCm: 40,
              widthCm: 30,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
        ],
      },
      d3Cards,
      existingAfterD2,
    );
    const crossArtistCollisionCode = d3CollisionPlan.failedCards?.[0]?.code ?? null;

    // 5c. Without explicit invNo, planIngest silently links Artist 2's "Study" to Artist 1's invNo
    const d3NoInvPlan = await planIngest(
      {
        branch: 'studio',
        inputFolder: corpus.d3AlexB,
        targetArchiveRoot: vaultRoot,
        batchDefaults: curatorBatchDefaults,
        items: [
          {
            cardId: d3Study.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              title: 'Study',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'glazed ceramic',
              heightCm: 40,
              widthCm: 30,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
        ],
      },
      d3Cards,
      existingAfterD2,
    );
    const crossArtistWithoutInvNoMerged =
      d3NoInvPlan.operations.find((op) => op.cardId === d3Study.cardId)?.metadata?.artworks[0]
        ?.invNo === 'TK-25-ALEXA-STUDY';

    // Commit Artist 2's uniquely titled work "Clay Vessel"
    const d3ClayPlan = await planIngest(
      {
        branch: 'studio',
        inputFolder: corpus.d3AlexB,
        targetArchiveRoot: vaultRoot,
        batchDefaults: curatorBatchDefaults,
        items: [
          {
            cardId: d3Clay.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              invNo: 'TK-25-ALEXB-CLAY',
              title: 'Clay Vessel',
              creator: 'Alex Novak',
              year: '2025',
              medium: 'stoneware',
              heightCm: 30,
              widthCm: 25,
              depthCm: 25,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
        ],
      },
      d3Cards,
      existingAfterD2,
    );
    await executeIngestPlan(d3ClayPlan, execCtx);
    await archive.rescanArchive();

    // 6. Delivery 4: Mira Valen (artist + curator) including a joint work with co-author
    const d4Cards = await scanIncomingFolder(corpus.d4Mira, platform);
    const d4PaperI = findCardByFileSubstring(d4Cards, 'paper-fold-i');
    const d4PaperII = findCardByFileSubstring(d4Cards, 'paper-fold-ii');
    const d4Plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: corpus.d4Mira,
        targetArchiveRoot: vaultRoot,
        batchDefaults: curatorBatchDefaults,
        items: [
          {
            cardId: d4PaperI.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              invNo: 'TK-25-MIRA-01',
              title: 'Paper Fold I',
              creator: 'Mira Valen',
              year: '2025',
              medium: 'ink on paper',
              heightCm: 50,
              widthCm: 70,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
          {
            cardId: d4PaperII.cardId,
            classification: 'artwork',
            artwork: makeArtwork({
              invNo: 'TK-25-MIRA-02',
              title: 'Paper Fold II',
              creator: 'Mira Valen',
              creators: ['Mira Valen', 'Alex Novak'],
              year: '2025',
              medium: 'ink on paper',
              heightCm: 50,
              widthCm: 70,
            }),
            shotVariant: 'wall',
            destinations: ['portfolio', 'website'],
          },
        ],
      },
      d4Cards,
      archive.listArtworks(),
    );
    await executeIngestPlan(d4Plan, execCtx);
    await archive.rescanArchive();
    const paperFoldII = archive.listArtworks().find((a) => a.artworkInvNo === 'TK-25-MIRA-02');
    const jointWorkCreatorsAfterIngest = paperFoldII?.creators ?? (paperFoldII?.creator ? [paperFoldII.creator] : []);

    // 7. Delivery 5: Shared Ground group exhibition + curator texts
    const d5Cards = await scanIncomingFolder(corpus.d5SharedGround, platform);
    const d5Install1 = findCardByFileSubstring(d5Cards, 'install-01');
    const d5Install2 = findCardByFileSubstring(d5Cards, 'install-02');
    const allArtworksBeforeEvent = archive.listArtworks();
    const visibleForShow = [
      allArtworksBeforeEvent.find((a) => a.artworkInvNo === 'TK-25-ALEXA-BLUE'),
      allArtworksBeforeEvent.find((a) => a.artworkInvNo === 'TK-25-ALEXB-CLAY'),
      allArtworksBeforeEvent.find((a) => a.artworkInvNo === 'TK-25-MIRA-01'),
    ]
      .filter((a): a is NonNullable<typeof a> => Boolean(a))
      .map((a) => ({
        invNo: a.artworkInvNo,
        title: a.title,
        creator: a.creator,
        creators: a.creators,
        year: a.year,
        medium: a.medium,
        heightCm: a.heightCm,
        widthCm: a.widthCm,
        depthCm: a.depthCm,
        dimensionsRaw: a.dimensionsRaw,
        copyright: a.copyright,
      }));
    const d5Items: IngestItemDecision[] = [
      {
        cardId: d5Install1.cardId,
        classification: 'view',
        viewKind: 'install',
        visibleArtworks: visibleForShow,
        destinations: ['portfolio', 'website'],
      },
      {
        cardId: d5Install2.cardId,
        classification: 'view',
        viewKind: 'install',
        visibleArtworks: visibleForShow,
        destinations: ['portfolio', 'website'],
      },
    ];
    const d5Plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: corpus.d5SharedGround,
        targetArchiveRoot: vaultRoot,
        batchDefaults: {
          ...curatorBatchDefaults,
          captureType: 'exhibition',
          eventName: 'Shared Ground',
          venue: 'Example Gallery',
          year: '2025',
          curator: ['Soren Lind', 'Mira Valen'],
          exhibitionText: corpus.curatorTexts['01-soren-lind-shared-ground-essay.md'],
          exhibitionTextAuthor: ['Soren Lind'],
          pressRelease: corpus.curatorTexts['06-soren-lind-shared-ground-press-release.md'],
          pressReleaseAuthor: 'Soren Lind',
          textFormat: 'md',
          eventParticipants: [
            { name: 'Alex Novak', isSelf: false },
            { name: 'Alex Novak', isSelf: false },
            { name: 'Mira Valen', isSelf: false },
          ],
        },
        items: d5Items,
      },
      d5Cards,
      allArtworksBeforeEvent,
      { existingEvents: archive.listEvents() },
    );
    await executeIngestPlan(d5Plan, execCtx);

    // Place standalone curator texts 2–5 into the vault to observe reachability
    const standaloneTextDir = path.join(vaultRoot, '2025', 'curator-texts');
    const standaloneNames = [
      '02-mira-valen-two-artists-essay.md',
      '03-soren-lind-alex-novak-a-note.md',
      '04-soren-lind-alex-novak-b-note.md',
      '05-soren-lind-mira-valen-bio.md',
    ];
    for (const name of standaloneNames) {
      writeSyntheticText(path.join(standaloneTextDir, name), corpus.curatorTexts[name]);
    }
    await archive.rescanArchive();

    const singleArtistShowComposition = deriveEventComposition([{ name: 'Mira Valen' }]);

    // 8. People & Events audit
    const people = archive.listPeople();
    const alexRows = people.filter((p) => p.personKey === 'alex novak');
    const alexMergedTitles = (alexRows[0]?.artworkInvNos ?? [])
      .map((inv) => archive.listArtworks().find((a) => a.artworkInvNo === inv)?.title ?? inv)
      .sort();
    const miraRow = people.find((p) => p.personKey === 'mira valen');
    const events = archive.listEvents();
    const sharedGround = events.find((e) => e.title === 'Shared Ground');
    const sharedGroundDetail = sharedGround ? archive.listEventDetail(sharedGround.eventId) : null;
    const sharedGroundInFolderTextNames = (sharedGroundDetail?.texts ?? [])
      .flatMap((t) => t.files.map((f) => f.fileNameNfc))
      .sort();
    const otherStacks = archive.getOtherFileStacks();
    const standaloneCuratorTextsInOther = otherStacks
      .flatMap((s) => s.files.map((f) => f.fileNameNfc))
      .filter((name) => standaloneNames.includes(name))
      .sort();
    const dualArtistTextInEventTexts = sharedGroundInFolderTextNames.includes(
      '02-mira-valen-two-artists-essay.md',
    );

    // 9. Portfolio audit
    const catalogueInput = await collectCatalogueInput(archive, vaultRoot);
    const snapshot = buildPortfolioSnapshot({
      ...catalogueInput,
      destination: 'portfolio',
    });
    const portfolioState = loadPortfolio(vaultRoot, { createIfMissing: true });
    const deck = composeDeck({
      snapshot,
      master: portfolioState.master.data,
      version: portfolioState.versions[0].data,
    });
    const creatorNames = ['Alex Novak', 'Mira Valen'];
    const portfolioDeckWorkSlidesWithCreatorText = deck.slides.filter((slide) => {
      if (slide.kind !== 'work' && slide.kind !== 'work-text') return false;
      const haystack = JSON.stringify({ text: slide.text, images: slide.images });
      return creatorNames.some((name) => haystack.includes(name));
    }).length;

    // 10. Exports audit (CSV, Pack, Share folder/ZIP, Website Kit)
    const allStacks = archive.listStacks({});
    const allShotKeys = allStacks.map((s) => s.shotKey);
    const csvPath = path.join(exportDir, 'inventory.csv');
    const csvResult = await exportInventoryCsv(allStacks, csvPath);
    const csvContent = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
    const csvHeader = csvContent.split(/\r?\n/)[0] ?? '';

    const packResult = await exportDestinationPack({
      scopeStacks: allStacks,
      allArchiveStacks: allStacks,
      events,
      pack: {
        slug: 'curator-selection',
        label: 'Curator Selection',
        destinations: ['portfolio'],
        format: 'folder',
        includeTexts: true,
      },
      destinationPath: exportDir,
    });
    const packFiles = walkFiles(packResult.outputPath).map((p) => path.basename(p));
    const captionsCsv = fs
      .readFileSync(path.join(packResult.outputPath, 'captions.csv'), 'utf8')
      .replace(/^\uFEFF/, '');
    const packCaptionsHeader = captionsCsv.split(/\r?\n/)[0] ?? '';
    const packIncludesDualArtistText = packFiles.includes('02-mira-valen-two-artists-essay.md');

    const shareFolderResult = await exportSharePackFolder(
      allStacks,
      path.join(exportDir, 'share-folder'),
      { includeTexts: true },
    );
    const shareZipResult = await exportSharePackZip(
      allStacks,
      path.join(exportDir, 'share.zip'),
      { includeTexts: true },
    );

    const websiteSnapshot = buildPortfolioSnapshot({
      ...catalogueInput,
      destination: 'website',
    });
    const websitePlan = planWebsiteKit(websiteSnapshot);
    const websiteSizes = new Map(
      websitePlan.images.map((img) => [img.shotId, { width: 480, height: 360 }]),
    );
    const websiteFiles = renderWebsiteKit(websiteSnapshot, websitePlan, websiteSizes);
    const websiteCatalogue = JSON.parse(websiteFiles.get('catalogue.json') ?? '{}') as {
      artist?: { name?: string };
      files?: string[];
    };
    const websiteSummary = summarizeWebsiteKit(websiteSnapshot, null);
    const workPages = [...websiteFiles.entries()].filter(([k]) => k.startsWith('works/'));
    const websiteKitWorkPageIncludesArtist = workPages.some(([, md]) =>
      /^- Artist(?:s)?:/m.test(md),
    );
    const allCuratorTextNames = Object.keys(corpus.curatorTexts);
    const websiteKitIncludesAnyCuratorText = (websiteCatalogue.files ?? []).some((f) =>
      allCuratorTextNames.includes(path.basename(f)),
    );

    // Silence unused-variable check while asserting archive-level list length matches
    expect(allShotKeys.length).toBe(allStacks.length);

    const manifestAfter = computeManifest(workRoot);

    return {
      manifestBefore,
      manifestAfter,
      summary: {
        vaultRole,
        vaultArtistProfileName,
        vaultArtistInfoName,
        importSessionCopiedStudioNote,
        importSessionHasPerCardCreator,
        creditStampsCuratorName,
        copyrightStampsCuratorName,
        resendBlueHorizonIdempotent,
        resendStudyCreatesSuffixSibling,
        resendStudyTargetFile,
        crossArtistTitleDraftMerged,
        crossArtistCollisionCode,
        crossArtistWithoutInvNoMerged,
        jointWorkCreatorsAfterIngest,
        singleArtistShowComposition,
        peopleCount: people.length,
        peopleFirstIsSelf: people[0]?.isSelf ?? false,
        peopleFirstName: people[0]?.name ?? '',
        peopleFirstRoles: people[0]?.roles ?? [],
        peopleFirstArtworkCount: people[0]?.artworkCount ?? 0,
        alexNovakPeopleRows: alexRows.length,
        alexNovakMergedArtworkTitles: alexMergedTitles,
        miraValenRoles: miraRow?.roles ?? [],
        sharedGroundParticipantCount: sharedGround?.participants?.length ?? 0,
        sharedGroundCurators: [...(sharedGround?.curators ?? [])].sort(),
        sharedGroundInFolderTextNames,
        standaloneCuratorTextsInOther,
        dualArtistTextInEventTexts,
        portfolioSnapshotArtistName: snapshot.artist.name,
        portfolioSnapshotWorkCount: snapshot.works.length,
        portfolioDeckWorkSlidesWithCreatorText,
        inventoryCsvHasCreatorColumn: csvHeader.split(',').includes('creator'),
        inventoryCsvRowCount: csvResult.rowCount,
        packCaptionsHeader,
        packIncludesDualArtistText,
        shareFolderFilesCopied: shareFolderResult.filesCopied,
        shareZipFilesAdded: shareZipResult.filesAdded,
        websiteKitArtistName: websiteCatalogue.artist?.name ?? '',
        websiteKitMissingArtistName: websiteSummary.missing.artistName,
        websiteKitWorkPageIncludesArtist,
        websiteKitIncludesAnyCuratorText,
      },
    };
  } finally {
    await archive.close().catch(() => undefined);
    await exiftool.close().catch(() => undefined);
  }
}

describe('F-014 — curator vault with many artists audit', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeWorkRoot(label: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `teka-f014-${label}-`));
    tempDirs.push(dir);
    return dir;
  }

  it(
    'exercises the synthetic curator vault end-to-end and leaves all deliveries byte-identical',
    async () => {
      const result = await runCuratorAudit(makeWorkRoot('audit'));
      const { manifestBefore, manifestAfter, summary } = result;

      // Byte-identical source delivery & curator text proof (4 + 4 + 2 + 2 + 3 delivery files + 6 curator texts)
      expect(manifestBefore).toHaveLength(21);
      expect(manifestAfter).toEqual(manifestBefore);

      // Emit manifest + summary when TEKA_F014_DUMP=1 so the audit report copies exact run output
      if (process.env.TEKA_F014_DUMP === '1') {
        console.log('F014_MANIFEST=' + JSON.stringify(manifestBefore, null, 2));
        console.log('F014_SUMMARY=' + JSON.stringify(summary, null, 2));
      }

      // Vault & profile
      expect(summary.vaultRole).toBe('curator');
      expect(summary.vaultArtistProfileName).toBe('');
      expect(summary.vaultArtistInfoName).toBe('');

      // Import session & copy gaps
      expect(summary.importSessionCopiedStudioNote).toBe(false);
      expect(summary.importSessionHasPerCardCreator).toBe(false);

      // Credit/copyright template resolves {artist} to batchArtistName (curator), not artwork.creator
      expect(summary.creditStampsCuratorName).toBe('© Soren Lind');
      expect(summary.copyrightStampsCuratorName).toBe('© Soren Lind, 2025');

      // Delivery 2 resend: byte-identical skips idempotently; retouched copy gets _01 sibling
      expect(summary.resendBlueHorizonIdempotent).toBe(true);
      expect(summary.resendStudyCreatesSuffixSibling).toBe(true);

      // Delivery 3 same-name artist / same title collision & silent merge
      expect(summary.crossArtistTitleDraftMerged).toBe(true);
      expect(summary.crossArtistCollisionCode).toBe('NAME_KEY_COLLISION');
      expect(summary.crossArtistWithoutInvNoMerged).toBe(true);

      // Delivery 4 joint work keeps its co-author through planIngest (F-046; the audit found it dropped)
      expect(summary.jointWorkCreatorsAfterIngest).toEqual(['Mira Valen', 'Alex Novak']);

      // Event composition misclassifies 1-artist show in curator vault as duo
      expect(summary.singleArtistShowComposition).toBe('duo');

      // People: curator forced as self/artist; same-name artists merged; artist+curator dual role works
      expect(summary.peopleFirstIsSelf).toBe(true);
      expect(summary.peopleFirstName).toBe('Soren Lind');
      expect(summary.peopleFirstRoles).toContain('artist');
      expect(summary.peopleFirstArtworkCount).toBe(0);
      expect(summary.alexNovakPeopleRows).toBe(1);
      expect(summary.alexNovakMergedArtworkTitles).toEqual([
        'Blue Horizon',
        'Clay Vessel',
        'Paper Fold II',
        'Red Interval',
        'Study',
      ]);
      expect(summary.miraValenRoles).toEqual(['artist', 'curator']);
      expect(summary.sharedGroundParticipantCount).toBe(2);
      expect(summary.sharedGroundCurators).toEqual(['Mira Valen', 'Soren Lind']);

      // Curator texts: in-folder event texts linked; standalone texts (incl. dual-artist) orphaned in Other
      expect(summary.sharedGroundInFolderTextNames).toEqual([
        'exhibition-text.md',
        'press-release.md',
        'shared-ground-essay.md',
      ]);
      expect(summary.standaloneCuratorTextsInOther).toEqual([
        '02-mira-valen-two-artists-essay.md',
        '03-soren-lind-alex-novak-a-note.md',
        '04-soren-lind-alex-novak-b-note.md',
        '05-soren-lind-mira-valen-bio.md',
      ]);
      expect(summary.dualArtistTextInEventTexts).toBe(false);

      // Portfolio: single blank artist; composer never renders work.creators on slides
      expect(summary.portfolioSnapshotArtistName).toBe('');
      expect(summary.portfolioSnapshotWorkCount).toBe(6);
      expect(summary.portfolioDeckWorkSlidesWithCreatorText).toBe(0);

      // Exports: inventory CSV has creator column; Pack captions.csv lacks creator & drops standalone text
      expect(summary.inventoryCsvHasCreatorColumn).toBe(true);
      expect(summary.inventoryCsvRowCount).toBeGreaterThanOrEqual(6);
      expect(summary.packCaptionsHeader).toBe('title,year,dimensions,medium,filename');
      expect(summary.packIncludesDualArtistText).toBe(false);
      expect(summary.shareFolderFilesCopied).toBeGreaterThan(0);
      expect(summary.shareZipFilesAdded).toBe(summary.shareFolderFilesCopied);

      // Website kit: single blank artist flagged missing; work markdown includes Artist line; no curator texts
      expect(summary.websiteKitArtistName).toBe('');
      expect(summary.websiteKitMissingArtistName).toBe(true);
      expect(summary.websiteKitWorkPageIncludesArtist).toBe(true);
      expect(summary.websiteKitIncludesAnyCuratorText).toBe(false);
    },
    60_000,
  );

  it(
    'is repeatable: two independent runs produce identical delivery manifests and audit findings',
    async () => {
      const run1 = await runCuratorAudit(makeWorkRoot('run1'));
      const run2 = await runCuratorAudit(makeWorkRoot('run2'));

      expect(run1.manifestAfter).toEqual(run1.manifestBefore);
      expect(run2.manifestAfter).toEqual(run2.manifestBefore);
      expect(run1.manifestBefore).toEqual(run2.manifestBefore);
      expect(run1.summary).toEqual(run2.summary);
    },
    90_000,
  );
});
