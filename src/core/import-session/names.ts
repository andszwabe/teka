import fs from 'node:fs';
import path from 'node:path';
import { sanitizeSlugAscii } from '../naming/engine';
import { toNfc } from '../naming/unicode';
import type { ImportContext } from '../../shared/import-context';

const MAX_STUDIO_NUMBER = 99;
const MAX_FOLDER_SUFFIX = 99;

/** `import_<venue-or-studio>_<title>_<YYYY-MM-DD>`, ASCII-folded, lowercase, never empty. */
export function buildImportFolderBase(context: ImportContext, dateIso: string): string {
  const where = context.captureType === 'exhibition' ? context.venue : context.photographer;
  const parts = [
    'import',
    sanitizeSlugAscii(where || 'shoot'),
    sanitizeSlugAscii(context.eventName || 'untitled'),
    dateIso.slice(0, 10),
  ].filter(Boolean);
  return parts.join('_');
}

/** Uniqueness is settled here, at creation, never later at export (D-90's reasoning, applied to import folders). */
export function allocateImportFolderName(importsRoot: string, base: string): string {
  if (!fs.existsSync(path.join(importsRoot, base))) return base;
  for (let n = 2; n <= MAX_FOLDER_SUFFIX; n += 1) {
    const candidate = `${base}_${String(n).padStart(2, '0')}`;
    if (!fs.existsSync(path.join(importsRoot, candidate))) return candidate;
  }
  throw new Error(`Cannot allocate an import folder name for "${base}": ${MAX_FOLDER_SUFFIX} taken`);
}

/** `studio-YYYY-MM-DD-NN`, the first free number of the day. */
export function nextStudioName(
  dateIso: string,
  existingNames: ReadonlySet<string>,
): string {
  const date = dateIso.slice(0, 10);
  for (let n = 1; n <= MAX_STUDIO_NUMBER; n += 1) {
    const candidate = `studio-${date}-${String(n).padStart(2, '0')}`;
    if (!existingNames.has(candidate)) return toNfc(candidate);
  }
  throw new Error(
    `Cannot allocate a studio import folder for ${date}: ${MAX_STUDIO_NUMBER} are taken`,
  );
}

/** The event folder name, unique under the import root. */
export function eventFolderName(
  context: ImportContext,
  dateIso: string,
  importsRoot: string,
): string {
  const base = buildImportFolderBase(context, dateIso);
  return toNfc(allocateImportFolderName(path.resolve(importsRoot), base));
}
