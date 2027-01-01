import fs from 'node:fs';
import path from 'node:path';
import type { TaskProgressSink } from '../../../shared/progress';
import type { MediaFamily } from '../../../shared/types';
import { toNfc } from '../../naming/unicode';
import { PersistentExifToolEngine, type RawTagRecord } from '../../metadata/exiftool-adapter';
import { embeddedFileFields } from '../../metadata/embedded-fields';
import type { PlatformAdapter } from '../../platform/types';
import { RAW_EXTENSIONS, RASTER_EXTENSIONS, shouldIgnoreFsEntry } from '../../scanner/classify';
import { captureEvidenceFrom } from './capture-evidence';
import { computeDeliveryStats, flagOutliers } from './outliers';
import { assignRoles } from './pairing';
import { openPdqCache, type PdqCache } from './pdq-cache';
import { deriveCards as deriveCardsFromNames } from './sequence';
import { resolveQualityHints } from './tiers';
import { analyzeTokens, keepDistinguishingTokens } from './tokens';
import type { CardGroup, StackContext, StackFile } from './types';
import { assignVerdicts } from './verify';

/**
 * E0 — collect and compose. The walk recurses through every subfolder on purpose: a delivery's
 * quality families usually live in sibling folders, and folder boundaries must not decide grouping.
 */

const SIDECAR_EXTENSIONS = new Set(['.xmp']);
const TEXT_EXTENSIONS = new Set(['.txt', '.md']);

function familyForExtension(extension: string): MediaFamily {
  if (SIDECAR_EXTENSIONS.has(extension)) return 'sidecar';
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  if (RAW_EXTENSIONS.has(extension)) return 'raw';
  if (RASTER_EXTENSIONS.has(extension)) return 'raster';
  return 'other';
}

function compareEntryName(left: fs.Dirent, right: fs.Dirent): number {
  if (left.name === right.name) return 0;
  return left.name < right.name ? -1 : 1;
}

async function collectFilePaths(rootPath: string): Promise<string[]> {
  const found: string[] = [];
  const pending: string[] = [rootPath];

  while (pending.length > 0) {
    const directory = pending.pop() as string;
    const entries = (await fs.promises.readdir(directory, { withFileTypes: true })).sort(
      compareEntryName,
    );
    for (const entry of entries) {
      if (shouldIgnoreFsEntry(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(fullPath);
      } else if (entry.isFile()) {
        found.push(fullPath);
      }
    }
  }
  return found;
}

function readTag(record: RawTagRecord, tag: string): unknown {
  if (Object.prototype.hasOwnProperty.call(record, tag)) return record[tag];
  const suffix = `:${tag}`;
  for (const [key, value] of Object.entries(record)) {
    if (key.endsWith(suffix)) return value;
  }
  return undefined;
}

function toDimension(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return null;
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function applyRecord(
  file: StackFile,
  record: RawTagRecord,
  secondLanguage: string | null | undefined,
): void {
  const width = toDimension(readTag(record, 'ImageWidth')) ?? toDimension(readTag(record, 'ExifImageWidth'));
  const height =
    toDimension(readTag(record, 'ImageHeight')) ?? toDimension(readTag(record, 'ExifImageHeight'));
  if (width !== null) file.width = width;
  if (height !== null) file.height = height;
  // The same tag the decoder's auto-rotate follows; 5–8 are the sideways orientations.
  const orientation = String(record['IFD0:Orientation'] ?? '');
  if (/rotate (90|270)|^[5-8]$/i.test(orientation)) file.quarterTurned = true;

  const make = toText(readTag(record, 'Make'));
  const model = toText(readTag(record, 'Model'));
  if (make !== null || model !== null) {
    file.device = { make, model };
  }

  file.capture = captureEvidenceFrom(
    record,
    width !== null && height !== null ? { width, height } : null,
  );

  // Camera originals are never archived, so only the images have values an import could replace.
  const embedded =
    file.family === 'raster' ? embeddedFileFields(record, file.stem, secondLanguage) : null;
  if (embedded) file.embedded = embedded;
}

export interface CollectDeliveryOptions {
  onProgress?: TaskProgressSink;
  /** The vault's second title language, for reading the title a file carries in it. */
  secondLanguage?: string | null;
}

async function readMetadata(
  collected: ReadonlyArray<StackFile>,
  { onProgress, secondLanguage }: CollectDeliveryOptions,
): Promise<void> {
  // Reading a cloud-only file would download it; its dimensions and device stay null.
  const files = collected.filter((file) => !file.dataless);
  if (files.length === 0) return;

  const total = files.length;
  const everyItem = total <= 50;
  let lastEmittedAt = Date.now();
  let lastDone = 0;

  onProgress?.({
    task: 'probe',
    stage: 'metadata',
    done: 0,
    total,
    label: 'Reading metadata',
  });

  const engine = new PersistentExifToolEngine();
  try {
    const records = await engine.readRawTagsBatch(
      files.map((file) => file.fsPath),
      (done) => {
        if (!onProgress || done <= lastDone) return;
        const now = Date.now();
        if (everyItem || done === total || now - lastEmittedAt >= 50) {
          lastEmittedAt = now;
          lastDone = done;
          onProgress({
            task: 'probe',
            stage: 'metadata',
            done,
            total,
            label: 'Reading metadata',
          });
        }
      },
    );
    for (const file of files) {
      const record = records.get(path.resolve(file.fsPath));
      if (record) applyRecord(file, record, secondLanguage);
    }
  } catch {
    // A single unreadable file must never fail the collect; dimensions and device stay null.
  } finally {
    await engine.close().catch(() => undefined);
    if (onProgress && lastDone < total) {
      onProgress({
        task: 'probe',
        stage: 'metadata',
        done: total,
        total,
        label: 'Reading metadata',
      });
    }
  }
}

export async function collectDelivery(
  root: string,
  platform: PlatformAdapter,
  options: CollectDeliveryOptions = {},
): Promise<StackFile[]> {
  const rootPath = path.resolve(root);
  const fsPaths = await collectFilePaths(rootPath);
  const files: StackFile[] = [];
  const onProgress = options.onProgress;

  const totalScan = fsPaths.length;
  const scanEveryItem = totalScan <= 50;
  let scanLastEmittedAt = Date.now();
  let scanLastDone = 0;

  if (onProgress && totalScan > 0) {
    onProgress({
      task: 'probe',
      stage: 'scanning',
      done: 0,
      total: totalScan,
      label: 'Scanning files',
    });
  }

  for (let i = 0; i < fsPaths.length; i += 1) {
    const fsPath = fsPaths[i];
    try {
      let stat: Awaited<ReturnType<PlatformAdapter['statEntry']>>;
      try {
        stat = await platform.statEntry(fsPath);
      } catch {
        continue;
      }
      if (!stat.isFile || stat.isSymlink) continue;

      const relativePath = path
        .relative(rootPath, fsPath)
        .split(path.sep)
        .map((segment) => toNfc(segment))
        .join('/');
      const directorySegments = relativePath.split('/').slice(0, -1);

      const name = toNfc(path.basename(fsPath));
      const rawExtension = path.extname(name);
      const extension = rawExtension.toLowerCase();
      const stem = rawExtension.length > 0 ? name.slice(0, name.length - rawExtension.length) : name;

      files.push({
        fsPath,
        relativePath,
        directorySegments,
        name,
        stem,
        extension,
        family: familyForExtension(extension),
        size: stat.stSize,
        mtimeMs: stat.stMtimeMs,
        width: null,
        height: null,
        dataless: stat.isDataless,
        device: null,
        tokens: [],
        analysisTokens: [],
        qualityHint: null,
        reducedCopy: false,
        variantLabel: null,
        verdict: 'pending',
        role: null,
        flags: [],
      });
    } finally {
      const done = i + 1;
      if (onProgress && done > scanLastDone) {
        const now = Date.now();
        if (scanEveryItem || done === totalScan || now - scanLastEmittedAt >= 50) {
          scanLastEmittedAt = now;
          scanLastDone = done;
          onProgress({
            task: 'probe',
            stage: 'scanning',
            done,
            total: totalScan,
            label: 'Scanning files',
          });
        }
      }
    }
  }

  await readMetadata(files, options);

  files.sort((left, right) => {
    if (left.relativePath === right.relativePath) return 0;
    return left.relativePath < right.relativePath ? -1 : 1;
  });
  return files;
}

export function deriveCardGroups(
  files: ReadonlyArray<StackFile>,
  context: StackContext,
): CardGroup[] {
  for (const file of files) {
    if (file.tokens.length === 0) analyzeTokens(file, context);
  }
  keepDistinguishingTokens(files, context);
  resolveQualityHints(files);
  return deriveCardsFromNames(files);
}

/**
 * The whole stacking pass, still headless: collect → name cards → verdicts → roles → flags. The
 * flag pass runs last, once, and only annotates: it re-runs no verdict and no role and changes no
 * membership. The cache is optional and disposable; without a `cacheDir` every file is measured
 * directly.
 */
export async function deriveCards(
  root: string,
  context: StackContext,
  platform: PlatformAdapter,
  options: { cacheDir?: string; concurrency?: number } = {},
): Promise<CardGroup[]> {
  const files = await collectDelivery(root, platform);
  const cards = deriveCardGroups(files, context);

  let cache: PdqCache | null = null;
  if (options.cacheDir) cache = openPdqCache(options.cacheDir);
  try {
    await assignVerdicts(cards, cache, options.concurrency);
    assignRoles(cards);
  } finally {
    cache?.close();
  }

  const stats = computeDeliveryStats(files, cards);
  flagOutliers(cards, files, stats);

  return cards;
}
