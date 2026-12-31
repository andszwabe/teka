import React, { useEffect, useMemo, useRef, useState } from 'react';
import { clampGridColumns } from '../../shared/grid-density';
import { countWords, ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import type { ImageStack as ImageStackModel } from '../../shared/types';
import { useArrowCards } from '../lib/arrow-cards';
import { GridDensityControls } from './GridDensityControls';
import { ImageStack } from './ImageStack';

const MIN_CARD_WIDTH_PX = 64;

export interface OtherFilesViewProps {
  stacks: ImageStackModel[];
  loading: boolean;
  error: string | null;
  filtered?: boolean;
  focusedShotKey?: string | null;
  selectedShotKeys: string[];
  onSelectStack: (shotKey: string) => void;
  onFocusStack?: (shotKey: string) => void;
  onToggleSelectStack?: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  onShowInFileManager: (folderPathNfc: string) => void;
  onRetry?: () => void;
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
  showStackIndicators?: boolean;
}

interface FolderGroup {
  folderPathNfc: string;
  label: string;
  stacks: ImageStackModel[];
}

export const OtherFilesView: React.FC<OtherFilesViewProps> = ({
  stacks,
  loading,
  error,
  filtered = false,
  focusedShotKey = null,
  selectedShotKeys,
  onSelectStack,
  onFocusStack,
  onToggleSelectStack,
  onOpenLoupe,
  onShowInFileManager,
  onRetry,
  gridColumns,
  onAdjustGridColumns,
  showStackIndicators = false,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);
  const selectedSet = useMemo(() => new Set(selectedShotKeys), [selectedShotKeys]);
  const selectionMode = selectedShotKeys.length > 0;

  useArrowCards({
    containerRef: scrollRef,
    focusedShotKey,
    onFocusShot: onFocusStack,
    onOpenLoupe,
  });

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

  const targetColumns = clampGridColumns(gridColumns);
  const { columns, columnGap, rowGap } = useMemo(() => {
    const usable = Math.max(240, containerWidth - 32);
    const provisionalGap = targetColumns >= 6 ? 12 : 24;
    const maxFitting = Math.max(
      1,
      Math.floor((usable + provisionalGap) / (MIN_CARD_WIDTH_PX + provisionalGap)),
    );
    const effective = Math.min(targetColumns, maxFitting);
    return {
      columns: effective,
      columnGap: effective >= 6 ? 12 : 24,
      rowGap: effective >= 6 ? 16 : 28,
    };
  }, [containerWidth, targetColumns]);

  const groups = useMemo<FolderGroup[]>(() => {
    const byFolder = new Map<string, FolderGroup>();
    for (const stack of stacks) {
      const key = stack.logicalParentDirNfc || stack.relativeFolderNfc || '';
      const existing = byFolder.get(key);
      if (existing) {
        existing.stacks.push(stack);
      } else {
        byFolder.set(key, {
          folderPathNfc: stack.logicalParentDirNfc,
          label: stack.relativeFolderNfc || 'Vault folder',
          stacks: [stack],
        });
      }
    }
    return Array.from(byFolder.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [stacks]);

  const cloudOnlyCount = useMemo(
    () => stacks.filter((s) => s.hasCloudOnlyFiles).length,
    [stacks],
  );

  return (
    <main data-testid="other-files-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      <div
        className="px-6 pt-4 pb-3 flex items-baseline justify-between gap-4 shrink-0"
        style={{ backgroundColor: 'var(--surface-app)' }}
      >
        <div className="min-w-0 flex items-baseline gap-3">
          <h1 className="font-editorial text-[24px] font-normal leading-tight m-0">
            Other files
          </h1>
          <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {countWords([stacks.length, 'item'])}
          </span>
        </div>
        <GridDensityControls
          gridColumns={gridColumns}
          onAdjustGridColumns={onAdjustGridColumns}
        />
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-4">
        {loading ? (
          <div
            data-testid="other-files-loading"
            role="status"
            className="py-16 text-center text-[13px]"
            style={{ color: 'var(--text-muted)' }}
          >
            Loading other files…
          </div>
        ) : error ? (
          <div
            data-testid="other-files-error"
            role="alert"
            className="py-16 flex flex-col items-center gap-3 text-center text-[13px]"
            style={{ color: 'var(--alert-error)' }}
          >
            <p className="m-0">{error}</p>
            {onRetry && (
              <button
                type="button"
                data-testid="other-files-retry"
                onClick={onRetry}
                className="h-7 px-3 text-[12px] border rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
              >
                Try again
              </button>
            )}
          </div>
        ) : stacks.length === 0 ? (
          <div
            data-testid="other-files-empty"
            className="py-16 text-center text-[13px]"
            style={{ color: 'var(--text-muted)' }}
          >
            {filtered
              ? 'No other files match the current search or filter.'
              : 'Every file belongs to an artwork or event'}
          </div>
        ) : (
          <div className="flex flex-col gap-7">
            {cloudOnlyCount > 0 && (
              <div
                data-testid="other-files-cloud-notice"
                role="status"
                className="text-[12px] pb-2 border-b"
                style={{
                  color: 'var(--text-secondary)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                {cloudOnlyCount === 1
                  ? `1 item is ${ONLY_IN_DRIVE_LABEL.toLowerCase()} and not downloaded to this computer yet.`
                  : `${cloudOnlyCount} items are ${ONLY_IN_DRIVE_LABEL.toLowerCase()} and not downloaded to this computer yet.`}
              </div>
            )}

            {groups.map((group) => (
              <section
                key={group.folderPathNfc || group.label}
                data-testid="other-files-folder-group"
                className="flex flex-col gap-3"
              >
                <div
                  data-testid="other-files-folder-header"
                  className="flex items-baseline justify-between gap-3 border-b pb-1.5"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="min-w-0 flex items-baseline gap-2.5">
                    <h2 className="text-[12px] font-mono font-normal m-0 truncate" style={{ color: 'var(--text-primary)' }}>
                      {group.label}
                    </h2>
                    <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {group.stacks.length}
                    </span>
                  </div>
                  {group.folderPathNfc && (
                    <button
                      type="button"
                      data-testid="other-files-show-in-file-manager"
                      onClick={() => onShowInFileManager(group.folderPathNfc)}
                      className="text-[11px] px-2 py-0.5 border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Show in file manager
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    columnGap: `${columnGap}px`,
                    rowGap: `${rowGap}px`,
                  }}
                >
                  {group.stacks.map((stack) => (
                    <ImageStack
                      key={stack.shotKey}
                      stack={stack}
                      arrowCard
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
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
};
