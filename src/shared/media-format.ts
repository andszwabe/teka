export interface MediaFormatFileLike {
  imageRole: 'raw' | 'master' | 'web' | 'sidecar' | 'other';
  pixelWidth?: number | null;
  pixelHeight?: number | null;
}

export function getLongEdgePx(
  width?: number | null,
  height?: number | null,
): number | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return Math.max(width, height);
}

export function formatMegapixelsCompact(
  width?: number | null,
  height?: number | null,
): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const mp = (width * height) / 1_000_000;
  if (mp >= 10) return `${Math.round(mp)} MP`;
  if (mp >= 1) return `${mp.toFixed(1).replace(/\.0$/, '')} MP`;
  return `${Math.max(width, height)} px`;
}

export function formatPixelDimensions(
  width?: number | null,
  height?: number | null,
): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return `${width} × ${height} px`;
}

export function formatMeasuredRoleLabel(file: MediaFormatFileLike): string {
  switch (file.imageRole) {
    case 'master':
      return 'master';
    case 'web': {
      const longEdge = getLongEdgePx(file.pixelWidth, file.pixelHeight);
      return longEdge ? `web · ${longEdge} px` : 'web';
    }
    case 'raw':
      return 'Uncompressed Raw';
    case 'sidecar':
      return 'Uncompressed Raw Sidecar';
    case 'other':
      return 'Other';
  }
}

/**
 * Formats a compact stack composition summary for cards, e.g.:
 *   "2 files · 92 MP + 4000 px"
 *   "3 files · 48 MP + 4000 px + Uncompressed Raw"
 *   "92 MP" (for a single raster file with dimensions)
 */
export function formatStackComposition(files: MediaFormatFileLike[]): string | null {
  const mediaFiles = files.filter((f) => f.imageRole !== 'sidecar');
  if (mediaFiles.length === 0) return null;

  const parts: string[] = [];
  for (const file of mediaFiles) {
    if (file.imageRole === 'master') {
      const label = formatMegapixelsCompact(file.pixelWidth, file.pixelHeight);
      parts.push(label ?? 'master');
    } else if (file.imageRole === 'web') {
      const longEdge = getLongEdgePx(file.pixelWidth, file.pixelHeight);
      parts.push(longEdge ? `${longEdge} px` : 'web');
    } else if (file.imageRole === 'raw') {
      parts.push('Uncompressed Raw');
    }
  }

  if (parts.length === 0) return null;

  if (files.length === 1) {
    return parts[0] === 'master' ? null : parts[0];
  }

  const countLabel = `${files.length} files`;
  return `${countLabel} · ${parts.join(' + ')}`;
}
