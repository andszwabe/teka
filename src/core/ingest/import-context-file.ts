import fs from 'node:fs';
import path from 'node:path';
import {
  IMPORT_CONTEXT_FILE,
  normalizeImportContext,
  type ImportContextFile,
} from '../../shared/import-context';

export function readImportContextFile(folderPath: string): ImportContextFile | null {
  const filePath = path.join(folderPath, IMPORT_CONTEXT_FILE);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ImportContextFile;
    return parsed?.schema === 1 ? normalizeImportContext(parsed) : null;
  } catch {
    return null;
  }
}

/**
 * The context recorded for an import folder, whether the folder itself or its `edited/` subfolder was
 * selected. Detection is by the presence of the file, never by the folder name, so a folder someone
 * renamed still works.
 */
export function detectImportContext(
  selectedPath: string,
): { folderPath: string; context: ImportContextFile } | null {
  const resolved = path.resolve(selectedPath);
  for (const candidate of [resolved, path.dirname(resolved)]) {
    const context = readImportContextFile(candidate);
    if (context) return { folderPath: candidate, context };
  }
  return null;
}
