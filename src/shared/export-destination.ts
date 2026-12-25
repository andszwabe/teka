export type ExportDestinationKind = 'folder' | 'file';

export const DEFAULT_CSV_FILENAME = 'teka-inventory.csv';
export const DEFAULT_SHARE_ZIP_FILENAME = 'teka-share-pack.zip';

export interface ResolveExportDestinationInput {
  activeVaultRoot: string;
  kind: ExportDestinationKind;
  defaultFileName?: string;
  rememberedDir?: string | null;
  overridePath?: string | null;
}

function detectSep(p: string): '/' | '\\' {
  return p.includes('\\') && !p.includes('/') ? '\\' : '/';
}

function trimTrailingSep(p: string): string {
  if (p === '/' || p === '\\') return p;
  if (/^[A-Za-z]:[\\/]?$/.test(p)) return p;
  return p.replace(/[\\/]+$/, '');
}

function joinPath(dir: string, leaf: string): string {
  const sep = detectSep(dir);
  const cleanDir = trimTrailingSep(dir);
  const cleanLeaf = leaf.replace(/^[\\/]+/, '');
  if (!cleanDir) return cleanLeaf;
  if (cleanDir.endsWith('/') || cleanDir.endsWith('\\')) {
    return `${cleanDir}${cleanLeaf}`;
  }
  return `${cleanDir}${sep}${cleanLeaf}`;
}

export function exportTypeKeyForPack(slug: string): string {
  const clean = slug.trim().toLowerCase().replace(/^pack-/, '') || 'pack';
  return `pack:${clean}`;
}

/**
 * Resolves the pre-filled destination for any export (CSV, Share Pack folder/zip, or Pack).
 * Priority:
 *   1. Explicit override path (for this run only)
 *   2. Remembered folder for this export type (from preferences)
 *   3. Default `<activeVaultRoot>/_exports` (folder) or `<activeVaultRoot>/_exports/<defaultFileName>` (file)
 */
export function resolveExportDestination(input: ResolveExportDestinationInput): string {
  const override = input.overridePath?.trim();
  if (override) {
    return override;
  }

  const remembered = input.rememberedDir?.trim();
  const vaultRoot = input.activeVaultRoot.trim();
  const baseDir = remembered
    ? trimTrailingSep(remembered)
    : vaultRoot
      ? joinPath(vaultRoot, '_exports')
      : '_exports';

  if (input.kind === 'folder') {
    return baseDir;
  }

  const fileName = input.defaultFileName?.trim();
  if (!fileName) {
    throw new Error('defaultFileName is required for file export destinations.');
  }
  return joinPath(baseDir, fileName);
}

/**
 * Extracts the folder path to remember for a given export destination.
 */
export function extractDestinationDir(destPath: string, kind: ExportDestinationKind): string {
  const clean = trimTrailingSep(destPath.trim());
  if (kind === 'folder') return clean;
  const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  if (lastSlash <= 0) return clean;
  return clean.slice(0, lastSlash);
}
