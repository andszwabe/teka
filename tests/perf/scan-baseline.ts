import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { CacheDb } from '../../src/core/db/database';
import { deriveFileId, hashImageData, hashSample } from '../../src/core/identity';
import { probeImageDimensions } from '../../src/core/imaging/dimensions';
import { hasArgfileUnsafeChar } from '../../src/core/metadata/exiftool-adapter';
import { driveConflictMarker, extractBaseStemNfc } from '../../src/core/naming/patterns';
import { normalizePathNfc, toNfc } from '../../src/core/naming/unicode';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FsEntryStat } from '../../src/core/platform/types';
import {
  classifyMediaFamily,
  isSyncWorkFolder,
  isTemporaryFile,
  shouldIgnoreFsEntry,
} from '../../src/core/scanner/classify';
import {
  scanArchiveDirectory,
  type ExistingScannedFileHint,
} from '../../src/core/scanner/scanner';
import { buildImageStacks } from '../../src/core/scanner/stacker';
import { buildStackIndex } from '../../src/core/stack-index';
import type { DualLayerMetadata, FileRecord } from '../../src/shared/types';

const YEARS = ['2022', '2023', '2024', '2025', '2026'] as const;

interface CachedBaseJpegs {
  master: Buffer;
  web: Buffer;
}

let cachedBaseJpegs: Promise<CachedBaseJpegs> | null = null;

function getBaseJpegs(): Promise<CachedBaseJpegs> {
  if (!cachedBaseJpegs) {
    cachedBaseJpegs = Promise.all([
      sharp({
        create: { width: 1600, height: 1200, channels: 3, background: { r: 120, g: 90, b: 70 } },
      })
        .jpeg({ quality: 90 })
        .toBuffer(),
      sharp({
        create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 90, b: 70 } },
      })
        .jpeg({ quality: 85 })
        .toBuffer(),
    ]).then(([master, web]) => ({ master, web }));
  }
  return cachedBaseJpegs;
}

/**
 * Appends a 12-byte ASCII marker after JPEG EOI (`0xFF 0xD9`) so every synthetic file yields a
 * distinct `headTailHash` and `imageDataHash` (`jpeg-scan:` hashes from SOS to EOF) while header
 * parsing still reads `1600x1200` (master) or `800x600` (web).
 */
function stampUniqueJpeg(base: Buffer, index: number): Buffer {
  const tag = Buffer.from(`\nTEKA${String(index).padStart(7, '0')}`, 'ascii');
  return Buffer.concat([base, tag]);
}

export interface SyntheticArchive {
  rootDir: string;
  fileCount: number;
  expectedDirCount: number;
  expectedStackCount: number;
  expectedArtworkCount: number;
  expectedEventCount: number;
  metadataByCanonicalPath: Map<string, DualLayerMetadata>;
  totalBytes: number;
}

/**
 * Builds a deterministic nested TEKA vault of `fileCount` synthetic JPEG files:
 * - 80% artwork files (4 files per work: 2 shots x web+master, with `<work>_master/` subfolder)
 * - 20% exhibition view files (20 files per exhibition: 10 shots x web+master, with `<exh>_master/`)
 *
 * Uses only synthetic data naming `Marcel Broodthaers` and `Example Gallery` (Brussels, Belgium).
 */
export async function createSyntheticArchive(
  rootDir: string,
  fileCount: number,
): Promise<SyntheticArchive> {
  if (!Number.isInteger(fileCount) || fileCount < 20 || fileCount % 20 !== 0) {
    throw new Error(`fileCount must be an integer multiple of 20 (>= 20), got ${fileCount}`);
  }

  const { master: masterBase, web: webBase } = await getBaseJpegs();
  const artworkFileCount = (fileCount * 4) / 5;
  const viewFileCount = fileCount - artworkFileCount;
  const workCount = artworkFileCount / 4;
  const exhibitionCount = viewFileCount / 20;

  const metadataByCanonicalPath = new Map<string, DualLayerMetadata>();
  let totalBytes = 0;
  let fileIndex = 0;

  fs.mkdirSync(rootDir, { recursive: true });
  for (const year of YEARS) {
    fs.mkdirSync(path.join(rootDir, year), { recursive: true });
  }

  const writeFile = (filePath: string, buf: Buffer, meta: DualLayerMetadata): void => {
    fs.writeFileSync(filePath, buf);
    totalBytes += buf.length;
    metadataByCanonicalPath.set(normalizePathNfc(path.resolve(filePath)), meta);
  };

  for (let w = 1; w <= workCount; w += 1) {
    const year = YEARS[(w - 1) % YEARS.length];
    const yy = year.slice(2);
    const workSlug = `${yy}_work-${String(w).padStart(4, '0')}_40x30cm`;
    const workDir = path.join(rootDir, year, workSlug);
    const workMasterDir = path.join(workDir, `${workSlug}_master`);
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(workMasterDir, { recursive: true });

    const invNo = `TEKA-${year}-${String(w).padStart(4, '0')}`;
    const title = `Work ${String(w).padStart(4, '0')}`;

    for (let s = 1; s <= 2; s += 1) {
      const shotSuffix = `0${s}`;
      const shotVariant = s === 1 ? 'crop' : 'detail';
      const did = `xmp.did:work-${w}-s${s}`;
      const baseMeta = {
        assetType: 'artwork' as const,
        shotVariant,
        artworks: [
          {
            invNo,
            title,
            creator: 'Marcel Broodthaers',
            creators: ['Marcel Broodthaers'],
            year,
            medium: 'Oil on canvas',
            media: ['Oil on canvas'],
            artworkType: 'Painting',
            artworkTypes: ['Painting'],
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: '© Marcel Broodthaers',
          },
        ],
        eventTitle: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: 'Marcel Broodthaers',
        credit: 'Photo: Marcel Broodthaers',
        copyright: '© Marcel Broodthaers',
        destinations: ['website' as const],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: did,
      };

      fileIndex += 1;
      writeFile(
        path.join(workDir, `${workSlug}_${shotSuffix}_web.jpg`),
        stampUniqueJpeg(webBase, fileIndex),
        { ...baseMeta, instanceId: `xmp.iid:work-${w}-s${s}-web` },
      );

      fileIndex += 1;
      writeFile(
        path.join(workMasterDir, `${workSlug}_${shotSuffix}_master.jpg`),
        stampUniqueJpeg(masterBase, fileIndex),
        { ...baseMeta, instanceId: `xmp.iid:work-${w}-s${s}-master` },
      );
    }
  }

  for (let e = 1; e <= exhibitionCount; e += 1) {
    const year = YEARS[(e - 1) % YEARS.length];
    const yy = year.slice(2);
    const exhSlug = `${yy}_example-exhibition-${String(e).padStart(3, '0')}`;
    const exhDir = path.join(rootDir, year, exhSlug);
    const exhMasterDir = path.join(exhDir, `${exhSlug}_master`);
    fs.mkdirSync(exhDir, { recursive: true });
    fs.mkdirSync(exhMasterDir, { recursive: true });

    const eventTitle = `Example Exhibition ${String(e).padStart(3, '0')}`;
    const eventId = `ev_perf_${String(e).padStart(4, '0')}`;

    for (let s = 1; s <= 10; s += 1) {
      const shotSuffix = String(s).padStart(2, '0');
      const did = `xmp.did:exh-${e}-s${s}`;
      const baseMeta = {
        assetType: 'view' as const,
        shotVariant: 'view' as const,
        artworks: [],
        eventTitle,
        eventId,
        eventYear: year,
        eventKind: 'gallery' as const,
        showKind: 'solo' as const,
        venue: 'Example Gallery',
        city: 'Brussels',
        country: 'Belgium',
        countryCode: 'BE',
        curator: null,
        photographer: 'Marcel Broodthaers',
        credit: 'Photo: Marcel Broodthaers',
        copyright: '© Marcel Broodthaers',
        destinations: ['website' as const],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: did,
      };

      fileIndex += 1;
      writeFile(
        path.join(exhDir, `${exhSlug}_view_${shotSuffix}_web.jpg`),
        stampUniqueJpeg(webBase, fileIndex),
        { ...baseMeta, instanceId: `xmp.iid:exh-${e}-s${s}-web` },
      );

      fileIndex += 1;
      writeFile(
        path.join(exhMasterDir, `${exhSlug}_view_${shotSuffix}_master.jpg`),
        stampUniqueJpeg(masterBase, fileIndex),
        { ...baseMeta, instanceId: `xmp.iid:exh-${e}-s${s}-master` },
      );
    }
  }

  return {
    rootDir,
    fileCount,
    expectedDirCount: YEARS.length + workCount * 2 + exhibitionCount * 2,
    expectedStackCount: fileCount / 2,
    expectedArtworkCount: workCount,
    expectedEventCount: exhibitionCount,
    metadataByCanonicalPath,
    totalBytes,
  };
}

export interface StageTimingSummary {
  medianMs: number;
  minMs: number;
  maxMs: number;
  samplesMs: number[];
}

export interface BaselineCounts {
  discoveredFiles: number;
  stattedEntries: number;
  dirCount: number;
  persistedFiles: number;
  uniqueFileIds: number;
  nonNullDimensions: number;
  nonNullHeadTailHashes: number;
  nonNullImageDataHashes: number;
  artworkCount: number;
  eventCount: number;
  stackCount: number;
  stackIndexSize: number;
  totalBytes: number;
}

export interface BaselineShares {
  walkColdPct: number;
  statColdPct: number;
  fingerprintColdPct: number;
  databaseColdPct: number;
  stackColdPct: number;
  walkPlusFingerprintColdPct: number;
  walkStatFingerprintColdPct: number;
  walkWarmPct: number;
  statWarmPct: number;
  fingerprintWarmPct: number;
  databaseWarmPct: number;
  stackWarmPct: number;
  walkPlusFingerprintWarmPct: number;
  walkStatFingerprintWarmPct: number;
}

export interface BaselineReport {
  fileCount: number;
  runs: number;
  counts: BaselineCounts;
  stages: {
    walk: StageTimingSummary;
    stat: StageTimingSummary;
    fingerprintCold: StageTimingSummary;
    fingerprintWarm: StageTimingSummary;
    hashSample: StageTimingSummary;
    probeDimensions: StageTimingSummary;
    hashImageData: StageTimingSummary;
    databaseCold: StageTimingSummary;
    databaseWarm: StageTimingSummary;
    stack: StageTimingSummary;
    scanCold: StageTimingSummary;
    scanWarm: StageTimingSummary;
    totalCold: StageTimingSummary;
    totalWarm: StageTimingSummary;
  };
  shares: BaselineShares;
  verdict: {
    walkAndFingerprintAreMainCostCold: boolean;
    walkAndFingerprintAreMainCostWarm: boolean;
    walkStatAndFingerprintAreMainCostCold: boolean;
    walkStatAndFingerprintAreMainCostWarm: boolean;
    walkingAndFingerprintingAreMainCost: boolean;
  };
}

function summarize(samples: number[]): StageTimingSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    medianMs,
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    samplesMs: samples,
  };
}

function pct(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

/**
 * Mirrors `scanArchiveDirectory`'s recursive `readdir` traversal without calling `platform.statEntry`
 * or hashing, returning every non-ignored path that `scanArchiveDirectory` would stat and the list
 * of regular files found.
 */
async function walkArchiveEntries(
  archiveRootRawPath: string,
): Promise<{ allEntries: string[]; filePaths: string[]; dirCount: number }> {
  const resolvedRootRaw = path.resolve(archiveRootRawPath);
  const allEntries: string[] = [];
  const filePaths: string[] = [];
  let dirCount = 0;

  async function walk(currentDirRaw: string): Promise<void> {
    const entries = await fs.promises.readdir(currentDirRaw, { withFileTypes: true });
    for (const entry of entries) {
      if (shouldIgnoreFsEntry(entry.name)) continue;
      if (hasArgfileUnsafeChar(entry.name)) continue;
      if (
        currentDirRaw === resolvedRootRaw &&
        (entry.name.toLowerCase() === '_exports' ||
          entry.name === '.teka' ||
          entry.name.toLowerCase() === 'imports' ||
          entry.name.toLowerCase().startsWith('imports-'))
      ) {
        continue;
      }

      const fullRawPath = path.join(currentDirRaw, entry.name);
      allEntries.push(fullRawPath);
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (isSyncWorkFolder(entry.name)) continue;
        dirCount += 1;
        await walk(fullRawPath);
        continue;
      }

      if (!entry.isFile() || isTemporaryFile(entry.name)) continue;
      filePaths.push(fullRawPath);
    }
  }

  await walk(resolvedRootRaw);
  return { allEntries, filePaths, dirCount };
}

export interface MeasureScanBaselineOptions {
  fileCount: number;
  runs?: number;
}

export async function measureScanBaseline(
  options: MeasureScanBaselineOptions,
): Promise<BaselineReport> {
  const runs = options.runs ?? 3;
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`runs must be a positive integer, got ${runs}`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-perf-d1-'));
  try {
    const vaultDir = path.join(tmpRoot, 'vault');
    const archiveRootNfc = normalizePathNfc(path.resolve(vaultDir));
    const fixture = await createSyntheticArchive(vaultDir, options.fileCount);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
      configBaseDirOverride: path.join(tmpRoot, 'config'),
    });

    // Untimed warmup pass so OS directory caches are consistent across measured runs.
    const warmup = await walkArchiveEntries(vaultDir);
    for (const entryPath of warmup.allEntries) {
      await platform.statEntry(entryPath);
    }

    const walkSamples: number[] = [];
    const statSamples: number[] = [];
    const fpColdSamples: number[] = [];
    const fpWarmSamples: number[] = [];
    const hashSampleSamples: number[] = [];
    const probeDimSamples: number[] = [];
    const hashImageDataSamples: number[] = [];
    const dbColdSamples: number[] = [];
    const dbWarmSamples: number[] = [];
    const stackSamples: number[] = [];
    const scanColdSamples: number[] = [];
    const scanWarmSamples: number[] = [];
    const totalColdSamples: number[] = [];
    const totalWarmSamples: number[] = [];

    let lastCounts: BaselineCounts | null = null;

    for (let i = 0; i < runs; i += 1) {
      // 1. Walk stage
      const walkStart = performance.now();
      const walked = await walkArchiveEntries(vaultDir);
      const walkMs = performance.now() - walkStart;
      walkSamples.push(walkMs);

      // 2. Stat stage (exact sequential `platform.statEntry` over every non-ignored entry)
      const statStart = performance.now();
      const statsByFile = new Map<string, FsEntryStat>();
      for (const entryPath of walked.allEntries) {
        const st = await platform.statEntry(entryPath);
        if (st.isFile) {
          statsByFile.set(entryPath, st);
        }
      }
      const statMs = performance.now() - statStart;
      statSamples.push(statMs);

      // 3a. Cold fingerprint stage (hashSample + probeImageDimensions + hashImageData + deriveFileId)
      let hashSampleMs = 0;
      let probeDimMs = 0;
      let hashImageDataMs = 0;
      const fpColdStart = performance.now();
      for (const filePath of walked.filePaths) {
        const st = statsByFile.get(filePath);
        if (!st || st.isDataless) continue;
        const fileNameNfc = toNfc(path.basename(filePath));
        const { extension, isSidecar } = extractBaseStemNfc(fileNameNfc);
        const mediaFamily = classifyMediaFamily(extension, isSidecar);

        const hsStart = performance.now();
        await hashSample(filePath);
        hashSampleMs += performance.now() - hsStart;

        const pdStart = performance.now();
        await probeImageDimensions(filePath, { isDataless: st.isDataless, mediaFamily });
        probeDimMs += performance.now() - pdStart;

        const hdStart = performance.now();
        const imageDataHash = await hashImageData(filePath, mediaFamily);
        hashImageDataMs += performance.now() - hdStart;

        deriveFileId(
          imageDataHash,
          normalizePathNfc(filePath),
          0,
          driveConflictMarker(fileNameNfc),
        );
      }
      const fpColdMs = performance.now() - fpColdStart;
      fpColdSamples.push(fpColdMs);
      hashSampleSamples.push(hashSampleMs);
      probeDimSamples.push(probeDimMs);
      hashImageDataSamples.push(hashImageDataMs);

      // 3b. Warm fingerprint stage (head/tail sample always recomputed; decode fast-path skipped)
      const fpWarmStart = performance.now();
      for (const filePath of walked.filePaths) {
        const st = statsByFile.get(filePath);
        if (!st || st.isDataless) continue;
        await hashSample(filePath);
      }
      const fpWarmMs = performance.now() - fpWarmStart;
      fpWarmSamples.push(fpWarmMs);

      // 4. Real scanner calibration (cold + warm)
      const scanColdStart = performance.now();
      const coldScanned = await scanArchiveDirectory(vaultDir, platform);
      const scanColdMs = performance.now() - scanColdStart;
      scanColdSamples.push(scanColdMs);

      const hints = new Map<string, ExistingScannedFileHint>(
        coldScanned.map((rec) => [
          rec.canonicalNfcPath,
          {
            stDev: rec.stDev,
            stIno: rec.stIno,
            stSize: rec.stSize,
            stMtimeMs: rec.stMtimeMs,
            headTailHash: rec.headTailHash,
            imageDataHash: rec.imageDataHash,
            pixelWidth: rec.pixelWidth ?? null,
            pixelHeight: rec.pixelHeight ?? null,
          },
        ]),
      );

      const scanWarmStart = performance.now();
      const warmScanned = await scanArchiveDirectory(vaultDir, platform, undefined, {
        existingFilesByPath: hints,
      });
      const scanWarmMs = performance.now() - scanWarmStart;
      scanWarmSamples.push(scanWarmMs);

      // 5. Database stage (fresh SQLite DB per run for cold, then warm resync on populated DB)
      const runCacheDir = path.join(tmpRoot, `db-run-${i}`);
      fs.mkdirSync(runCacheDir, { recursive: true });
      const dbPath = path.join(runCacheDir, 'index.sqlite');
      const db = new CacheDb(dbPath, runCacheDir);

      let persistedFiles: FileRecord[];
      let dbColdMs: number;
      let dbWarmMs: number;
      let artworkCount: number;
      let eventCount: number;
      try {
        const dbColdStart = performance.now();
        db.syncScannedFiles(coldScanned, fixture.metadataByCanonicalPath);
        persistedFiles = db.getAllFiles();
        dbColdMs = performance.now() - dbColdStart;

        const dbWarmStart = performance.now();
        db.syncScannedFiles(warmScanned);
        persistedFiles = db.getAllFiles();
        dbWarmMs = performance.now() - dbWarmStart;

        artworkCount = db.getAllArtworkRows().length;
        eventCount = db.getAllEventRows().length;
      } finally {
        db.close();
      }
      dbColdSamples.push(dbColdMs);
      dbWarmSamples.push(dbWarmMs);

      // 6. Stack stage (`buildImageStacks` + `buildStackIndex`, matching `refreshInMemoryStacks`)
      const stackStart = performance.now();
      const stacks = buildImageStacks(persistedFiles, archiveRootNfc);
      const stackIndex = buildStackIndex(stacks);
      const stackMs = performance.now() - stackStart;
      stackSamples.push(stackMs);

      totalColdSamples.push(walkMs + statMs + fpColdMs + dbColdMs + stackMs);
      totalWarmSamples.push(walkMs + statMs + fpWarmMs + dbWarmMs + stackMs);

      lastCounts = {
        discoveredFiles: walked.filePaths.length,
        stattedEntries: walked.allEntries.length,
        dirCount: walked.dirCount,
        persistedFiles: persistedFiles.length,
        uniqueFileIds: new Set(persistedFiles.map((f) => f.fileId)).size,
        nonNullDimensions: persistedFiles.filter(
          (f) => f.pixelWidth !== null && f.pixelHeight !== null,
        ).length,
        nonNullHeadTailHashes: persistedFiles.filter((f) => f.headTailHash !== null).length,
        nonNullImageDataHashes: persistedFiles.filter((f) => f.imageDataHash !== null).length,
        artworkCount,
        eventCount,
        stackCount: stacks.length,
        stackIndexSize: stackIndex.size,
        totalBytes: fixture.totalBytes,
      };
    }

    const stages = {
      walk: summarize(walkSamples),
      stat: summarize(statSamples),
      fingerprintCold: summarize(fpColdSamples),
      fingerprintWarm: summarize(fpWarmSamples),
      hashSample: summarize(hashSampleSamples),
      probeDimensions: summarize(probeDimSamples),
      hashImageData: summarize(hashImageDataSamples),
      databaseCold: summarize(dbColdSamples),
      databaseWarm: summarize(dbWarmSamples),
      stack: summarize(stackSamples),
      scanCold: summarize(scanColdSamples),
      scanWarm: summarize(scanWarmSamples),
      totalCold: summarize(totalColdSamples),
      totalWarm: summarize(totalWarmSamples),
    };

    const coldSum =
      stages.walk.medianMs +
      stages.stat.medianMs +
      stages.fingerprintCold.medianMs +
      stages.databaseCold.medianMs +
      stages.stack.medianMs;
    const warmSum =
      stages.walk.medianMs +
      stages.stat.medianMs +
      stages.fingerprintWarm.medianMs +
      stages.databaseWarm.medianMs +
      stages.stack.medianMs;

    const shares: BaselineShares = {
      walkColdPct: pct(stages.walk.medianMs, coldSum),
      statColdPct: pct(stages.stat.medianMs, coldSum),
      fingerprintColdPct: pct(stages.fingerprintCold.medianMs, coldSum),
      databaseColdPct: pct(stages.databaseCold.medianMs, coldSum),
      stackColdPct: pct(stages.stack.medianMs, coldSum),
      walkPlusFingerprintColdPct: pct(
        stages.walk.medianMs + stages.fingerprintCold.medianMs,
        coldSum,
      ),
      walkStatFingerprintColdPct: pct(
        stages.walk.medianMs + stages.stat.medianMs + stages.fingerprintCold.medianMs,
        coldSum,
      ),
      walkWarmPct: pct(stages.walk.medianMs, warmSum),
      statWarmPct: pct(stages.stat.medianMs, warmSum),
      fingerprintWarmPct: pct(stages.fingerprintWarm.medianMs, warmSum),
      databaseWarmPct: pct(stages.databaseWarm.medianMs, warmSum),
      stackWarmPct: pct(stages.stack.medianMs, warmSum),
      walkPlusFingerprintWarmPct: pct(
        stages.walk.medianMs + stages.fingerprintWarm.medianMs,
        warmSum,
      ),
      walkStatFingerprintWarmPct: pct(
        stages.walk.medianMs + stages.stat.medianMs + stages.fingerprintWarm.medianMs,
        warmSum,
      ),
    };

    const walkAndFingerprintAreMainCostCold = shares.walkPlusFingerprintColdPct > 50;
    const walkAndFingerprintAreMainCostWarm = shares.walkPlusFingerprintWarmPct > 50;
    const walkStatAndFingerprintAreMainCostCold = shares.walkStatFingerprintColdPct > 50;
    const walkStatAndFingerprintAreMainCostWarm = shares.walkStatFingerprintWarmPct > 50;

    return {
      fileCount: options.fileCount,
      runs,
      counts: lastCounts!,
      stages,
      shares,
      verdict: {
        walkAndFingerprintAreMainCostCold,
        walkAndFingerprintAreMainCostWarm,
        walkStatAndFingerprintAreMainCostCold,
        walkStatAndFingerprintAreMainCostWarm,
        walkingAndFingerprintingAreMainCost:
          walkAndFingerprintAreMainCostCold && walkAndFingerprintAreMainCostWarm,
      },
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function fmtMs(ms: number): string {
  return ms.toFixed(1);
}

function fmtRange(s: StageTimingSummary): string {
  return `${fmtMs(s.minMs)}–${fmtMs(s.maxMs)}`;
}

function fmtPct(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function formatBaselineMarkdown(results: readonly BaselineReport[]): string {
  const lines: string[] = [];
  lines.push('## D1 Scanner & Index Pipeline Baseline');
  lines.push('');

  for (const r of results) {
    const c = r.counts;
    const s = r.stages;
    const sh = r.shares;
    const coldSum =
      s.walk.medianMs +
      s.stat.medianMs +
      s.fingerprintCold.medianMs +
      s.databaseCold.medianMs +
      s.stack.medianMs;
    const warmSum =
      s.walk.medianMs +
      s.stat.medianMs +
      s.fingerprintWarm.medianMs +
      s.databaseWarm.medianMs +
      s.stack.medianMs;

    lines.push(
      `### ${r.fileCount.toLocaleString('en-US')} files (${c.dirCount} dirs, ${c.stackCount} stacks, ${c.artworkCount} artworks, ${c.eventCount} events, ${(c.totalBytes / (1024 * 1024)).toFixed(1)} MiB, ${r.runs} runs)`,
    );
    lines.push('');
    lines.push('| Stage | Cold median (ms) | Cold min–max | Cold % | Warm median (ms) | Warm min–max | Warm % |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    lines.push(
      `| walk | ${fmtMs(s.walk.medianMs)} | ${fmtRange(s.walk)} | ${fmtPct(sh.walkColdPct)} | ${fmtMs(s.walk.medianMs)} | ${fmtRange(s.walk)} | ${fmtPct(sh.walkWarmPct)} |`,
    );
    lines.push(
      `| stat | ${fmtMs(s.stat.medianMs)} | ${fmtRange(s.stat)} | ${fmtPct(sh.statColdPct)} | ${fmtMs(s.stat.medianMs)} | ${fmtRange(s.stat)} | ${fmtPct(sh.statWarmPct)} |`,
    );
    lines.push(
      `| fingerprint | ${fmtMs(s.fingerprintCold.medianMs)} | ${fmtRange(s.fingerprintCold)} | ${fmtPct(sh.fingerprintColdPct)} | ${fmtMs(s.fingerprintWarm.medianMs)} | ${fmtRange(s.fingerprintWarm)} | ${fmtPct(sh.fingerprintWarmPct)} |`,
    );
    lines.push(
      `| &nbsp;&nbsp;↳ hashSample | ${fmtMs(s.hashSample.medianMs)} | ${fmtRange(s.hashSample)} | ${fmtPct(pct(s.hashSample.medianMs, coldSum))} | ${fmtMs(s.fingerprintWarm.medianMs)} | ${fmtRange(s.fingerprintWarm)} | ${fmtPct(sh.fingerprintWarmPct)} |`,
    );
    lines.push(
      `| &nbsp;&nbsp;↳ probeImageDimensions | ${fmtMs(s.probeDimensions.medianMs)} | ${fmtRange(s.probeDimensions)} | ${fmtPct(pct(s.probeDimensions.medianMs, coldSum))} | — | — | — |`,
    );
    lines.push(
      `| &nbsp;&nbsp;↳ hashImageData | ${fmtMs(s.hashImageData.medianMs)} | ${fmtRange(s.hashImageData)} | ${fmtPct(pct(s.hashImageData.medianMs, coldSum))} | — | — | — |`,
    );
    lines.push(
      `| database | ${fmtMs(s.databaseCold.medianMs)} | ${fmtRange(s.databaseCold)} | ${fmtPct(sh.databaseColdPct)} | ${fmtMs(s.databaseWarm.medianMs)} | ${fmtRange(s.databaseWarm)} | ${fmtPct(sh.databaseWarmPct)} |`,
    );
    lines.push(
      `| stack | ${fmtMs(s.stack.medianMs)} | ${fmtRange(s.stack)} | ${fmtPct(sh.stackColdPct)} | ${fmtMs(s.stack.medianMs)} | ${fmtRange(s.stack)} | ${fmtPct(sh.stackWarmPct)} |`,
    );
    lines.push(
      `| **Sum of stage medians** | **${fmtMs(coldSum)}** | ${fmtRange(s.totalCold)} | **100.0%** | **${fmtMs(warmSum)}** | ${fmtRange(s.totalWarm)} | **100.0%** |`,
    );
    lines.push(
      `| \`scanArchiveDirectory\` (cal.) | ${fmtMs(s.scanCold.medianMs)} | ${fmtRange(s.scanCold)} | — | ${fmtMs(s.scanWarm.medianMs)} | ${fmtRange(s.scanWarm)} | — |`,
    );
    lines.push('');
    lines.push(
      `- **walk + fingerprint**: cold ${fmtPct(sh.walkPlusFingerprintColdPct)} | warm ${fmtPct(sh.walkPlusFingerprintWarmPct)}`,
    );
    lines.push(
      `- **walk + stat + fingerprint**: cold ${fmtPct(sh.walkStatFingerprintColdPct)} | warm ${fmtPct(sh.walkStatFingerprintWarmPct)}`,
    );
    lines.push('');
  }

  if (results.length >= 2) {
    const small = results.find((r) => r.fileCount === 1_000) ?? results[0];
    const large = results.find((r) => r.fileCount === 10_000) ?? results[results.length - 1];
    const ratio = (a: number, b: number) => (b > 0 ? `${(a / b).toFixed(2)}×` : 'n/a');
    lines.push(`### Scaling (${large.fileCount} / ${small.fileCount})`);
    lines.push('');
    lines.push('| Stage | Ratio |');
    lines.push('| :--- | ---: |');
    lines.push(`| walk | ${ratio(large.stages.walk.medianMs, small.stages.walk.medianMs)} |`);
    lines.push(`| stat | ${ratio(large.stages.stat.medianMs, small.stages.stat.medianMs)} |`);
    lines.push(
      `| fingerprint (cold) | ${ratio(large.stages.fingerprintCold.medianMs, small.stages.fingerprintCold.medianMs)} |`,
    );
    lines.push(
      `| fingerprint (warm) | ${ratio(large.stages.fingerprintWarm.medianMs, small.stages.fingerprintWarm.medianMs)} |`,
    );
    lines.push(
      `| database (cold) | ${ratio(large.stages.databaseCold.medianMs, small.stages.databaseCold.medianMs)} |`,
    );
    lines.push(
      `| database (warm) | ${ratio(large.stages.databaseWarm.medianMs, small.stages.databaseWarm.medianMs)} |`,
    );
    lines.push(`| stack | ${ratio(large.stages.stack.medianMs, small.stages.stack.medianMs)} |`);
    lines.push(
      `| scanArchiveDirectory (cold) | ${ratio(large.stages.scanCold.medianMs, small.stages.scanCold.medianMs)} |`,
    );
    lines.push(
      `| scanArchiveDirectory (warm) | ${ratio(large.stages.scanWarm.medianMs, small.stages.scanWarm.medianMs)} |`,
    );
    lines.push(
      `| total (cold) | ${ratio(large.stages.totalCold.medianMs, small.stages.totalCold.medianMs)} |`,
    );
    lines.push(
      `| total (warm) | ${ratio(large.stages.totalWarm.medianMs, small.stages.totalWarm.medianMs)} |`,
    );
    lines.push('');
  }

  return lines.join('\n');
}
