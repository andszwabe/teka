import React from 'react';
import {
  clampGridColumns,
  GRID_COLUMNS_MAX,
  GRID_COLUMNS_MIN,
  gridColumnDeltaForZoom,
} from '../../shared/grid-density';

const BUTTON_CLASS =
  'w-6 h-6 flex items-center justify-center text-[13px] leading-none border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--text-secondary)] disabled:active:bg-transparent';

export interface GridDensityControlsProps {
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
}

/**
 * The two zoom controls. `+` zooms in (fewer columns, bigger pictures) and `−`
 * zooms out (more columns, smaller pictures), so the test ids describe what the
 * button does to the pictures rather than what it does to the number.
 */
export const GridDensityControls: React.FC<GridDensityControlsProps> = ({
  gridColumns,
  onAdjustGridColumns,
}) => {
  const targetColumns = clampGridColumns(gridColumns);
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Grid zoom">
      <button
        type="button"
        data-testid="grid-density-decrease"
        data-zoom-direction="out"
        aria-label="Zoom out"
        title={`Zoom out — smaller pictures (${targetColumns} per row)`}
        disabled={targetColumns >= GRID_COLUMNS_MAX}
        onClick={() => onAdjustGridColumns(gridColumnDeltaForZoom('out'))}
        className={BUTTON_CLASS}
      >
        −
      </button>
      <button
        type="button"
        data-testid="grid-density-increase"
        data-zoom-direction="in"
        aria-label="Zoom in"
        title={`Zoom in — bigger pictures (${targetColumns} per row)`}
        disabled={targetColumns <= GRID_COLUMNS_MIN}
        onClick={() => onAdjustGridColumns(gridColumnDeltaForZoom('in'))}
        className={BUTTON_CLASS}
      >
        +
      </button>
    </div>
  );
};
