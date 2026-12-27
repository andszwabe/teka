import fs from 'node:fs';
import path from 'node:path';
import { personNames } from '../../shared/person-names';
import type {
  EventSummary,
  ExportCsvResult,
  ExportPackDefinition,
  ExportPackPreview,
  ExportPackResult,
  ExportShareFolderResult,
  ExportShareZipResult,
  FileRecord,
  ImageStack,
} from '../../shared/types';
import { renderEntryMedium } from '../../shared/vocabularies';
import { formatDimensionsDisplay, sanitizeSlugAscii } from '../naming/engine';
import { toNfc } from '../naming/unicode';
import { writeZipStreaming, type ZipStreamEntry } from './zip-stream';

export {
  DEFAULT_CSV_FILENAME,
  DEFAULT_SHARE_ZIP_FILENAME,
  exportTypeKeyForPack,
  extractDestinationDir,
  resolveExportDestination,
  type ExportDestinationKind,
  type ResolveExportDestinationInput,
} from '../../shared/export-destination';

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = toNfc(String(value));
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function yamlScalar(val: string): string {
  const clean = toNfc(val).replace(/\r?\n/g, ' ').trim();
  if (/[:#"'[\]{}&*!|>%@`]/.test(clean) || clean === '') {
    return JSON.stringify(clean);
  }
  return clean;
}

/**
 * Formats YAML front matter for an exhibition/event markdown document, including
 * required `year` and optional `opening_date` / `closing_date` / `author`.
 */
export function formatEventFrontMatter(params: {
  title: string;
  venue?: string | null;
  year?: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
  author?: string | null;
}): string {
  const lines = ['---', `title: ${yamlScalar(params.title)}`];
  if (params.venue?.trim()) lines.push(`venue: ${yamlScalar(params.venue)}`);
  if (params.year?.trim()) lines.push(`year: ${yamlScalar(params.year)}`);
  if (params.openingDate?.trim()) lines.push(`opening_date: ${yamlScalar(params.openingDate)}`);
  if (params.closingDate?.trim()) lines.push(`closing_date: ${yamlScalar(params.closingDate)}`);
  if (params.author?.trim()) lines.push(`author: ${yamlScalar(params.author)}`);
  lines.push('---');
  return toNfc(lines.join('\n'));
}

/**
 * Generates a clean on-demand UTF-8 CSV spreadsheet with separate numeric dimension
 * columns (`height_cm`, `width_cm`, `depth_cm` — NO embedded unit symbols), compatible
 * with Art Galleria, Artlogic, and Artwork Archive. Never writes inside the archive.
 */
export async function exportInventoryCsv(
  stacks: ImageStack[],
  outputPath: string,
): Promise<ExportCsvResult> {
  const headers = [
    'artwork_inv_no',
    'title',
    'creator',
    'year',
    'height_cm',
    'width_cm',
    'depth_cm',
    'medium',
    'asset_role',
    'shot_variant',
    'exhibition',
    'event_kind',
    'show_kind',
    'venue',
    'city',
    'country',
    'curator',
    'photographer',
    'credit',
    'copyright',
    'destinations',
    'relative_folder',
    'base_filename',
  ];

  const rows: string[] = [headers.join(',')];

  for (const stack of stacks) {
    if (stack.assetRole === 'accompanying_text') continue;
    const meta = stack.metadata;
    const art = meta?.artworks[0];
    const row = [
      art?.invNo ?? '',
      art?.title ?? stack.displayTitle,
      // D-106 / R-02: the CSV must not silently drop co-authors; IPTC lists join with '; '.
      (art?.creators && art.creators.length > 0 ? art.creators.join('; ') : art?.creator) ?? '',
      art?.year ?? stack.year ?? '',
      art?.heightCm ?? '',
      art?.widthCm ?? '',
      art?.depthCm ?? '',
      art ? renderEntryMedium(art) : '',
      stack.assetRole,
      meta?.shotVariant ?? stack.parsed.shotVariant ?? '',
      meta?.eventTitle ?? '',
      meta?.eventKind ?? '',
      meta?.showKind ?? '',
      meta?.venue ?? stack.parsed.venue ?? '',
      meta?.city ?? '',
      meta?.country ?? '',
      personNames(meta?.curator).join('; '),
      meta?.photographer ?? '',
      meta?.credit ?? '',
      meta?.copyright ?? art?.copyright ?? '',
      (meta?.destinations ?? []).join('; '),
      stack.relativeFolderNfc,
      stack.baseName,
    ];
    rows.push(row.map(csvEscape).join(','));
  }

  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, '\uFEFF' + rows.join('\r\n') + '\r\n', 'utf8');
  return { outputPath, rowCount: rows.length - 1 };
}

/** Exported for the R-12 selection test; the share exporters call it internally. */
export function collectShareFiles(
  stacks: ImageStack[],
  includeTexts: boolean,
): Array<{ sourcePath: string; entryName: string }> {
  const usedNames = new Set<string>();
  const out: Array<{ sourcePath: string; entryName: string }> = [];

  const uniqueName = (name: string): string => {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let candidate = name;
    let counter = 1;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem}_${String(counter++).padStart(2, '0')}${ext}`;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  };

  for (const stack of stacks) {
    if (stack.assetRole === 'accompanying_text') {
      if (!includeTexts) continue;
      for (const f of stack.files) {
        if (f.isDataless) continue;
        out.push({ sourcePath: f.rawFsPath, entryName: uniqueName(f.fileNameNfc) });
      }
      continue;
    }

    // R-12, §8(b) option (a): a share export sends the shot's `web` JPEG; only when none exists does the
    // lone delivered JPEG (the master, D-90) stand in. The area sort must never pick a large JPEG master
    // over an existing web copy — that is the generation-loss invitation D-93 forbids.
    const web = stack.files.find((f) => f.imageRole === 'web' && !f.isDataless && (f.extension === '.jpg' || f.extension === '.jpeg'));
    const jpeg = web ?? selectLargestJpegInShot(stack);
    if (jpeg) {
      out.push({ sourcePath: jpeg.rawFsPath, entryName: uniqueName(jpeg.fileNameNfc) });
    }
  }

  return out;
}

/**
 * Copies selected JPEGs (and optional accompanying texts) into a chosen Share Pack folder.
 */
export async function exportSharePackFolder(
  stacks: ImageStack[],
  outputDir: string,
  options: { includeTexts?: boolean } = {},
): Promise<ExportShareFolderResult> {
  const entries = collectShareFiles(stacks, options.includeTexts ?? true);
  await fs.promises.mkdir(outputDir, { recursive: true });

  for (const item of entries) {
    await fs.promises.copyFile(item.sourcePath, path.join(outputDir, item.entryName));
  }

  return { outputDir, filesCopied: entries.length };
}


/**
 * Packages selected JPEGs (and optional accompanying texts) into a standard UTF-8 ZIP archive.
 *
 * Streaming on purpose (A-P0-2): entries are written one at a time and no file is read into a buffer, so a 20 x 40 MB
 * share export costs a chunk of memory instead of the payload.
 */
export async function exportSharePackZip(
  stacks: ImageStack[],
  outputPath: string,
  options: { includeTexts?: boolean } = {},
): Promise<ExportShareZipResult> {
  const entries = collectShareFiles(stacks, options.includeTexts ?? true);
  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await writeZipStreaming(
    outputPath,
    entries.map((item) => ({ entryName: item.entryName, sourcePath: item.sourcePath })),
  );
  return { outputPath, filesAdded: entries.length };
}

export function formatPackOutputBaseName(slug: string): string {
  const clean = sanitizeSlugAscii(slug) || 'pack';
  return clean.startsWith('pack-') ? clean : `pack-${clean}`;
}

/** Exported for the R-12 selection test; the export paths call it internally. */
export function selectLargestJpegInShot(stack: ImageStack): FileRecord | null {
  const jpegs = stack.files.filter(
    (f) =>
      (f.imageRole === 'master' || f.imageRole === 'web') &&
      !f.isDataless &&
      (f.extension === '.jpg' || f.extension === '.jpeg'),
  );
  if (jpegs.length === 0) return null;
  // The PACK path uses this: the largest JPEG in the shot is the master to ship. The SHARE path must NOT
  // use it bare (R-12, §8(b) option (a)) — it goes through shareImageForStack, which prefers `web`.
  // A lone delivered JPEG is the master (D-90), so it is the right pack and share fallback alike.
  jpegs.sort((a, b) => {
    const areaA = (a.pixelWidth ?? 0) * (a.pixelHeight ?? 0);
    const areaB = (b.pixelWidth ?? 0) * (b.pixelHeight ?? 0);
    if (areaB !== areaA) return areaB - areaA;
    if (b.stSize !== a.stSize) return b.stSize - a.stSize;
    return a.fileNameNfc.localeCompare(b.fileNameNfc);
  });
  return jpegs[0];
}

export function selectStacksForPack(
  scopeStacks: ImageStack[],
  pack: ExportPackDefinition,
): ImageStack[] {
  const targetDests = new Set(pack.destinations);
  if (targetDests.size === 0) return [];
  return scopeStacks.filter((s) => {
    if (s.assetRole === 'accompanying_text') return false;
    const dests = s.metadata?.destinations ?? [];
    return dests.some((d) => targetDests.has(d));
  });
}

function collectPackContents(params: {
  scopeStacks: ImageStack[];
  allArchiveStacks: ImageStack[];
  events?: EventSummary[];
  pack: ExportPackDefinition;
}): {
  matchedStacks: ImageStack[];
  jpegItems: Array<{ stack: ImageStack; file: FileRecord; entryName: string }>;
  textItems: Array<{ sourcePath: string; entryName: string }>;
  captionsCsvContent: string;
} {
  const { scopeStacks, allArchiveStacks, events = [], pack } = params;
  const matchedStacks = selectStacksForPack(scopeStacks, pack);

  const usedNames = new Set<string>(['captions.csv']);
  const uniqueName = (name: string): string => {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let candidate = name;
    let counter = 1;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem}_${String(counter++).padStart(2, '0')}${ext}`;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  };

  const jpegItems: Array<{ stack: ImageStack; file: FileRecord; entryName: string }> = [];
  for (const stack of matchedStacks) {
    const largestJpeg = selectLargestJpegInShot(stack);
    if (!largestJpeg) continue;
    jpegItems.push({
      stack,
      file: largestJpeg,
      entryName: uniqueName(largestJpeg.fileNameNfc),
    });
  }

  // Collect event & artwork texts belonging to the matched stacks when includeTexts is enabled
  const textItems: Array<{ sourcePath: string; entryName: string }> = [];
  if (pack.includeTexts && matchedStacks.length > 0) {
    const relevantDirs = new Set<string>();
    const eventsByTitle = new Map<string, EventSummary[]>();
    for (const ev of events) {
      const slug = sanitizeSlugAscii(ev.title) || ev.title.toLowerCase();
      const arr = eventsByTitle.get(slug);
      if (arr) arr.push(ev);
      else eventsByTitle.set(slug, [ev]);
    }

    for (const s of matchedStacks) {
      relevantDirs.add(s.logicalParentDirNfc);
      if (s.metadata?.eventTitle) {
        const slug =
          sanitizeSlugAscii(s.metadata.eventTitle) || s.metadata.eventTitle.toLowerCase();
        for (const ev of eventsByTitle.get(slug) ?? []) {
          if (ev.defaultFolderPath) {
            relevantDirs.add(ev.defaultFolderPath);
          }
        }
      }
    }

    const dirList = Array.from(relevantDirs);
    const isUnderRelevantDir = (dirNfc: string): boolean =>
      dirList.some((root) => {
        const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
        return dirNfc === root || dirNfc.startsWith(prefix);
      });

    const seenTextPaths = new Set<string>();
    const candidateStacks = allArchiveStacks.length > 0 ? allArchiveStacks : scopeStacks;
    for (const st of candidateStacks) {
      if (st.assetRole !== 'accompanying_text') continue;
      if (!isUnderRelevantDir(st.logicalParentDirNfc)) continue;
      for (const f of st.files) {
        if (f.isDataless || seenTextPaths.has(f.canonicalNfcPath)) continue;
        seenTextPaths.add(f.canonicalNfcPath);
        textItems.push({ sourcePath: f.rawFsPath, entryName: uniqueName(f.fileNameNfc) });
      }
    }
  }

  // Build Cargo-ready captions.csv (title, year, dimensions, medium, filename)
  const captionHeaders = ['title', 'year', 'dimensions', 'medium', 'filename'];
  const captionRows: string[] = [captionHeaders.join(',')];
  for (const item of jpegItems) {
    const meta = item.stack.metadata;
    const art = meta?.artworks[0];
    const title = art?.title ?? item.stack.displayTitle;
    const year = art?.year ?? item.stack.year ?? '';
    const dimensions =
      art?.dimensionsRaw ??
      formatDimensionsDisplay(art?.heightCm, art?.widthCm, art?.depthCm) ??
      item.stack.parsed.dimensionsRaw ??
      '';
    const medium = art ? renderEntryMedium(art) : '';
    captionRows.push([title, year, dimensions, medium, item.entryName].map(csvEscape).join(','));
  }

  const captionsCsvContent = '\uFEFF' + captionRows.join('\r\n') + '\r\n';
  return { matchedStacks, jpegItems, textItems, captionsCsvContent };
}

export function previewExportPack(params: {
  scopeStacks: ImageStack[];
  allArchiveStacks: ImageStack[];
  events?: EventSummary[];
  pack: ExportPackDefinition;
}): ExportPackPreview {
  const contents = collectPackContents(params);
  return {
    slug: params.pack.slug,
    matchedStacks: contents.matchedStacks.length,
    jpegFiles: contents.jpegItems.length,
    textFiles: contents.textItems.length,
  };
}


/**
 * Runs a saved destination Pack export: writes `pack-<slug>/` (folder) or `pack-<slug>.zip`
 * containing each matching stack's largest web JPEG, optional event/artwork texts,
 * and `captions.csv` (title, year, dimensions, medium, filename). Never includes Masters or RAWs.
 */
export async function exportDestinationPack(params: {
  scopeStacks: ImageStack[];
  allArchiveStacks: ImageStack[];
  events?: EventSummary[];
  pack: ExportPackDefinition;
  destinationPath: string;
}): Promise<ExportPackResult> {
  const { pack, destinationPath } = params;
  const { matchedStacks, jpegItems, textItems, captionsCsvContent } = collectPackContents(params);
  const baseName = formatPackOutputBaseName(pack.slug);

  if (pack.format === 'folder') {
    const outDir =
      path.basename(destinationPath).toLowerCase() === baseName.toLowerCase()
        ? destinationPath
        : path.join(destinationPath, baseName);
    await fs.promises.mkdir(outDir, { recursive: true });

    for (const item of jpegItems) {
      await fs.promises.copyFile(item.file.rawFsPath, path.join(outDir, item.entryName));
    }
    for (const txt of textItems) {
      await fs.promises.copyFile(txt.sourcePath, path.join(outDir, txt.entryName));
    }
    await fs.promises.writeFile(path.join(outDir, 'captions.csv'), captionsCsvContent, 'utf8');

    return {
      packSlug: pack.slug,
      format: 'folder',
      outputPath: outDir,
      matchedStackCount: matchedStacks.length,
      filesWritten: jpegItems.length + textItems.length + 1,
      captionsRowCount: jpegItems.length,
    };
  }

  // ZIP format
  const zipPath = destinationPath.toLowerCase().endsWith('.zip')
    ? destinationPath
    : path.join(destinationPath, `${baseName}.zip`);
  await fs.promises.mkdir(path.dirname(zipPath), { recursive: true });

  // Streamed one entry at a time: the pack is never held in memory (A-P0-2 shares this writer).
  const entries: ZipStreamEntry[] = [
    ...jpegItems.map((item) => ({ entryName: item.entryName, sourcePath: item.file.rawFsPath })),
    ...textItems.map((txt) => ({ entryName: txt.entryName, sourcePath: txt.sourcePath })),
    { entryName: 'captions.csv', data: Buffer.from(captionsCsvContent, 'utf8') },
  ];

  await writeZipStreaming(zipPath, entries);
  return {
    packSlug: pack.slug,
    format: 'zip',
    outputPath: zipPath,
    matchedStackCount: matchedStacks.length,
    filesWritten: entries.length,
    captionsRowCount: jpegItems.length,
  };
}
