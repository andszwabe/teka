import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { clampGridColumns } from '../../shared/grid-density';
import { countWords } from '../../shared/plain-words';
import type { ImageStack as ImageStackModel } from '../../shared/types';
import { GridDensityControls } from './GridDensityControls';
import { ImageStack } from './ImageStack';
import { isLargePhotoKey } from '../lib/arrow-cards';
import { shouldGalleryGridHandleKeyEvent } from '../lib/keyboard-focus';

const MIN_CARD_WIDTH_PX = 64;
const YEAR_HEADER_HEIGHT_PX = 42;

export function computeGalleryGridLayout(containerWidth: number, gridColumns: number) {
  const targetColumns = clampGridColumns(gridColumns);
  const usable = Math.max(240, containerWidth - 32);
  const provisionalGap = targetColumns >= 6 ? 12 : 24;
  const maxFitting = Math.max(
    1,
    Math.floor((usable + provisionalGap) / (MIN_CARD_WIDTH_PX + provisionalGap)),
  );
  const columns = Math.min(targetColumns, maxFitting);
  const columnGap = columns >= 6 ? 12 : 24;
  const rowGap = columns >= 6 ? 16 : 28;
  const cardWidth = Math.max(
    MIN_CARD_WIDTH_PX,
    (usable - columnGap * (columns - 1)) / columns,
  );
  const thumbHeight = Math.ceil(cardWidth);
  const captionHeight = columns >= 6 ? 56 : 92;
  const estimatedRowHeight = thumbHeight + captionHeight + rowGap + 4;
  return { columns, columnGap, rowGap, cardWidth, estimatedRowHeight };
}

type VirtualRow =
  | { kind: 'year-header'; key: string; yearLabel: string; count: number }
  | { kind: 'cards'; key: string; stacks: ImageStackModel[] };

interface GalleryGridProps {
  stacks: ImageStackModel[];
  focusedShotKey?: string | null;
  selectedShotKeys: string[];
  onSelectStack: (shotKey: string) => void;
  onFocusStack?: (shotKey: string) => void;
  onToggleSelectStack?: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  headingTitle: string;
  headingSubtitle: string;
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
  showStackIndicators?: boolean;
  groupByYear?: boolean;
}

export const GalleryGrid: React.FC<GalleryGridProps> = ({
  stacks,
  focusedShotKey = null,
  selectedShotKeys,
  onSelectStack,
  onFocusStack,
  onToggleSelectStack,
  onOpenLoupe,
  headingTitle,
  headingSubtitle,
  gridColumns,
  onAdjustGridColumns,
  showStackIndicators = false,
  groupByYear = false,
}) => {
  const selectedSet = useMemo(() => new Set(selectedShotKeys), [selectedShotKeys]);
  const selectionMode = selectedShotKeys.length > 0;
  const primaryActiveKey = focusedShotKey ?? selectedShotKeys[selectedShotKeys.length - 1] ?? null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const { columns, columnGap, rowGap, estimatedRowHeight } = useMemo(
    () => computeGalleryGridLayout(containerWidth, gridColumns),
    [containerWidth, gridColumns],
  );

  const { virtualRows, flatOrderedStacks, shotKeyToRowIndex } = useMemo(() => {
    const rows: VirtualRow[] = [];
    const ordered: ImageStackModel[] = [];
    const keyToRow = new Map<string, number>();

    if (!groupByYear) {
      for (let i = 0; i < stacks.length; i += columns) {
        const slice = stacks.slice(i, i + columns);
        const rowIndex = rows.length;
        rows.push({ kind: 'cards', key: `row-${rowIndex}`, stacks: slice });
        for (const s of slice) {
          ordered.push(s);
          keyToRow.set(s.shotKey, rowIndex);
        }
      }
      return { virtualRows: rows, flatOrderedStacks: ordered, shotKeyToRowIndex: keyToRow };
    }

    const byYear = new Map<string, ImageStackModel[]>();
    for (const s of stacks) {
      const y = s.year && s.year.trim() ? s.year.trim() : 'Undated';
      const bucket = byYear.get(y);
      if (bucket) bucket.push(s);
      else byYear.set(y, [s]);
    }

    const sortedYears = Array.from(byYear.keys()).sort((a, b) => {
      if (a === 'Undated') return 1;
      if (b === 'Undated') return -1;
      return b.localeCompare(a);
    });

    for (const yearLabel of sortedYears) {
      const bucket = byYear.get(yearLabel) ?? [];
      rows.push({
        kind: 'year-header',
        key: `year-${yearLabel}`,
        yearLabel,
        count: bucket.length,
      });
      for (let i = 0; i < bucket.length; i += columns) {
        const slice = bucket.slice(i, i + columns);
        const rowIndex = rows.length;
        rows.push({ kind: 'cards', key: `year-${yearLabel}-row-${i}`, stacks: slice });
        for (const s of slice) {
          ordered.push(s);
          keyToRow.set(s.shotKey, rowIndex);
        }
      }
    }

    return { virtualRows: rows, flatOrderedStacks: ordered, shotKeyToRowIndex: keyToRow };
  }, [stacks, columns, groupByYear]);

  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      virtualRows[index]?.kind === 'year-header' ? YEAR_HEADER_HEIGHT_PX : estimatedRowHeight,
    measureElement: (element, entry) => {
      const boxSize = entry?.borderBoxSize?.[0]?.blockSize;
      if (typeof boxSize === 'number' && boxSize > 0) {
        return Math.ceil(boxSize);
      }
      const rectHeight = element.getBoundingClientRect?.().height;
      if (typeof rectHeight === 'number' && rectHeight > 0) {
        return Math.ceil(rectHeight);
      }
      return (element as HTMLElement).offsetHeight || estimatedRowHeight;
    },
    overscan: 4,
  });

  const didMountLayoutRef = useRef(false);
  useEffect(() => {
    if (!didMountLayoutRef.current) {
      didMountLayoutRef.current = true;
      return;
    }
    rowVirtualizer.measure();
    for (const el of rowVirtualizer.elementsCache.values()) {
      rowVirtualizer.measureElement(el);
    }
  }, [estimatedRowHeight, columns, containerWidth, groupByYear, virtualRows.length, rowVirtualizer]);

  // Keyboard navigation (Arrow keys + Space or F for Loupe)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isLarge = isLargePhotoKey(e);
      if (!isLarge && !shouldGalleryGridHandleKeyEvent(e)) {
        return;
      }
      if (flatOrderedStacks.length === 0) return;

      const idx = primaryActiveKey
        ? flatOrderedStacks.findIndex((s) => s.shotKey === primaryActiveKey)
        : -1;
      const focusShot = onFocusStack ?? onSelectStack;

      if (isLarge || e.key === ' ') {
        e.preventDefault();
        const active = idx >= 0 ? flatOrderedStacks[idx] : flatOrderedStacks[0];
        if (active) {
          focusShot(active.shotKey);
          onOpenLoupe(active.shotKey);
        }
        return;
      }

      let nextIdx: number;
      if (e.key === 'ArrowRight')
        nextIdx = idx < 0 ? 0 : Math.min(flatOrderedStacks.length - 1, idx + 1);
      else if (e.key === 'ArrowLeft') nextIdx = idx < 0 ? 0 : Math.max(0, idx - 1);
      else if (e.key === 'ArrowDown')
        nextIdx = idx < 0 ? 0 : Math.min(flatOrderedStacks.length - 1, idx + columns);
      else if (e.key === 'ArrowUp') nextIdx = idx < 0 ? 0 : Math.max(0, idx - columns);
      else return;

      e.preventDefault();
      const next = flatOrderedStacks[nextIdx];
      if (next) {
        focusShot(next.shotKey);
        const rowIndex = shotKeyToRowIndex.get(next.shotKey);
        if (rowIndex !== undefined) {
          rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' });
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    flatOrderedStacks,
    shotKeyToRowIndex,
    primaryActiveKey,
    columns,
    onSelectStack,
    onFocusStack,
    onOpenLoupe,
    rowVirtualizer,
  ]);

  return (
    <main className="flex-1 flex flex-col min-w-0 min-h-0">
      {/* Section Header */}
      <div
        className="px-6 py-4 border-b flex items-baseline justify-between gap-4 shrink-0"
        style={{
          backgroundColor: 'var(--surface-app)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="min-w-0">
          <h1 className="font-editorial text-[24px] font-normal leading-tight truncate m-0">
            {headingTitle}
          </h1>
          {headingSubtitle.trim().length > 0 && (
            <p className="text-[12px] mt-0.5 mb-0 truncate" style={{ color: 'var(--text-secondary)' }}>
              {headingSubtitle}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <GridDensityControls
            gridColumns={gridColumns}
            onAdjustGridColumns={onAdjustGridColumns}
          />
          <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {countWords([stacks.length, 'shot'])}
          </div>
        </div>
      </div>

      {/* Virtualized Grid */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {stacks.length === 0 ? (
          <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            No shots match the current view or filters.
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const row = virtualRows[virtualRow.index];
              if (!row) return null;

              if (row.kind === 'year-header') {
                return (
                  <div
                    key={row.key}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    data-testid="year-group-header"
                    data-year={row.yearLabel}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${YEAR_HEADER_HEIGHT_PX}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                      borderColor: 'var(--border-hairline)',
                    }}
                    className="flex items-baseline justify-between border-b pb-1.5 pt-2"
                  >
                    <h2 className="font-editorial text-[19px] font-normal leading-none m-0">
                      {row.yearLabel}
                    </h2>
                    <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {countWords([row.count, 'shot'])}
                    </span>
                  </div>
                );
              }

              return (
                <div
                  key={row.key}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  data-testid="gallery-grid-row"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                    display: 'grid',
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    columnGap: `${columnGap}px`,
                    paddingBottom: `${rowGap}px`,
                    paddingTop: '4px',
                  }}
                >
                  {row.stacks.map((stack) => (
                    <ImageStack
                      key={stack.shotKey}
                      stack={stack}
                      focused={focusedShotKey === stack.shotKey}
                      selected={selectedSet.has(stack.shotKey)}
                      selectionMode={selectionMode}
                      compact={columns >= 6}
                      showStackIndicators={showStackIndicators}
                      onSelect={() => onSelectStack(stack.shotKey)}
                      onToggleSelect={
                        onToggleSelectStack ? () => onToggleSelectStack(stack.shotKey) : undefined
                      }
                      onOpenLoupe={() => onOpenLoupe(stack.shotKey)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
};
