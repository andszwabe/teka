export const GRID_COLUMNS_MIN = 2;
export const GRID_COLUMNS_MAX = 8;
export const GRID_COLUMNS_DEFAULT = 4;

export function clampGridColumns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return GRID_COLUMNS_DEFAULT;
  }
  const rounded = Math.round(value);
  return Math.min(GRID_COLUMNS_MAX, Math.max(GRID_COLUMNS_MIN, rounded));
}

export type GridZoomDirection = 'in' | 'out';

/**
 * Zoom follows the pictures, not the column number: zooming in means fewer
 * columns (bigger pictures), zooming out means more columns (smaller pictures).
 */
export function gridColumnDeltaForZoom(direction: GridZoomDirection): number {
  return direction === 'in' ? -1 : 1;
}

export function gridColumnsForZoom(value: unknown, direction: GridZoomDirection): number {
  return clampGridColumns(clampGridColumns(value) + gridColumnDeltaForZoom(direction));
}
