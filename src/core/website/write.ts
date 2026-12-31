/**
 * Writes `<vault>/_exports/website/`. The new kit is built beside the old one and swapped in only
 * when complete, so a failed export leaves the previous kit as it was. A folder holding anything
 * TEKA did not put there is never replaced.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WEBSITE_CATALOGUE_FILE, WEBSITE_KIT_FORMAT, WEBSITE_README_FILE } from './kit';

/** The export cannot go ahead. The message is written for the user and shown as it is. */
export class WebsiteExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebsiteExportError';
  }
}

export interface WebsiteKitContents {
  /** Kit path -> text. */
  texts: ReadonlyMap<string, string>;
  /** Kit path -> an already prepared, metadata-free image to copy. */
  images: ReadonlyMap<string, string>;
}

/** Files the computer or the sync app adds on its own. */
const SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'icon\r']);

export function websiteKitPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '_exports', 'website');
}

/** `false` when nothing is there; refuses links and files standing where a folder belongs. */
function isOrdinaryFolder(dir: string, shown: string): boolean {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) {
    throw new WebsiteExportError(
      `“${shown}” in your vault is not an ordinary folder, so TEKA did not create the website files. Move it somewhere else, then try again.`,
    );
  }
  return true;
}

/** A forward-slash path that stays inside the kit folder. */
function isKitPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !/[\\:]/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

interface PreviousCatalogue {
  format?: unknown;
  version?: unknown;
  files?: unknown;
  works?: { page?: unknown; images?: { file?: unknown }[] }[];
}

/** Version 1 catalogues had no file list; their files are named work by work. */
function versionOneFiles(catalogue: PreviousCatalogue): unknown[] {
  const files: unknown[] = [WEBSITE_CATALOGUE_FILE, WEBSITE_README_FILE];
  for (const work of catalogue.works ?? []) {
    files.push(work.page, ...(work.images ?? []).map((image) => image.file));
  }
  return files;
}

/**
 * The text of the existing kit's `catalogue.json`. `null` when the vault has no kit; an empty
 * string when there is a kit folder whose catalogue cannot be read.
 */
export function readPreviousCatalogue(vaultRoot: string): string | null {
  const kitDir = websiteKitPath(vaultRoot);
  const ordinary = [path.dirname(kitDir), kitDir].map((dir) =>
    fs.lstatSync(dir, { throwIfNoEntry: false }),
  );
  if (ordinary.some((stat) => !stat)) return null;
  if (ordinary.some((stat) => !stat!.isDirectory())) return '';
  try {
    return fs.readFileSync(path.join(kitDir, WEBSITE_CATALOGUE_FILE), 'utf8');
  } catch {
    return '';
  }
}

/** File paths the existing kit says it holds; empty when there is no readable kit. */
function previousKitFiles(kitDir: string): Set<string> {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(kitDir, WEBSITE_CATALOGUE_FILE), 'utf8'),
    ) as PreviousCatalogue;
    if (parsed.format !== WEBSITE_KIT_FORMAT) return new Set();
    const listed = parsed.version === 1 ? versionOneFiles(parsed) : parsed.files;
    return new Set(Array.isArray(listed) ? listed.filter(isKitPath) : []);
  } catch {
    return new Set();
  }
}

function assertReplaceable(kitDir: string): void {
  if (!isOrdinaryFolder(kitDir, '_exports/website')) return;
  const known = previousKitFiles(kitDir);
  // TEKA always makes these two folders, even when it has nothing to put in them.
  const folders = new Set(['works', 'images']);
  for (const file of known) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
  }
  const visit = (relative: string): void => {
    for (const entry of fs.readdirSync(path.join(kitDir, relative), { withFileTypes: true })) {
      if (SYSTEM_FILES.has(entry.name.toLowerCase())) continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory() && folders.has(child)) {
        visit(child);
      } else if (!entry.isFile() || !known.has(child)) {
        throw new WebsiteExportError(
          `TEKA did not replace your website files, because it cannot tell that it made “_exports/website/${child}”. Move it somewhere else, then export again.`,
        );
      }
    }
  };
  visit('');
}

export interface WriteWebsiteKitOptions {
  /** Checked immediately before every filesystem write/move; throw to abort before touching disk. */
  beforeWrite?: () => void;
}

/** Returns the folder of the finished kit. */
export async function writeWebsiteKit(
  vaultRoot: string,
  contents: WebsiteKitContents,
  options?: WriteWebsiteKitOptions,
): Promise<string> {
  const beforeWrite = options?.beforeWrite;
  const kitDir = websiteKitPath(vaultRoot);
  const exportsDir = path.dirname(kitDir);
  // Not recursive: a vault that has just been moved away must not be created again.
  if (!isOrdinaryFolder(exportsDir, '_exports')) {
    beforeWrite?.();
    await fs.promises.mkdir(exportsDir);
  }
  assertReplaceable(kitDir);

  const token = crypto.randomUUID();
  const staging = path.join(exportsDir, `.website-new-${token}`);
  const retired = path.join(exportsDir, `.website-previous-${token}`);
  try {
    beforeWrite?.();
    await fs.promises.mkdir(staging);
    beforeWrite?.();
    await fs.promises.mkdir(path.join(staging, 'works'));
    beforeWrite?.();
    await fs.promises.mkdir(path.join(staging, 'images'));
    for (const [relative, text] of contents.texts) {
      beforeWrite?.();
      await fs.promises.writeFile(path.join(staging, relative), text, 'utf8');
    }
    for (const [relative, source] of contents.images) {
      beforeWrite?.();
      await fs.promises.copyFile(source, path.join(staging, relative));
    }

    // Checked again: files may have arrived while the new kit was being written.
    beforeWrite?.();
    assertReplaceable(kitDir);
    const hadPrevious = fs.existsSync(kitDir);
    if (hadPrevious) {
      beforeWrite?.();
      await fs.promises.rename(kitDir, retired);
    }
    try {
      beforeWrite?.();
      await fs.promises.rename(staging, kitDir);
    } catch (err) {
      if (hadPrevious) await fs.promises.rename(retired, kitDir);
      throw err;
    }
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  // The new kit is in place; a leftover old copy does no harm.
  await fs.promises.rm(retired, { recursive: true, force: true }).catch(() => undefined);
  return kitDir;
}
