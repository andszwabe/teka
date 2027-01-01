import React from 'react';
import type { ImageStack as ImageStackModel } from '../../shared/types';
import { ImageThumb } from './ImageThumb';

/** Left sidebar width in px; the dock lives to the right of it. */
const SIDEBAR_WIDTH = 264;

interface SelectionDockProps {
  /** Selected stacks, in the order the user picked them. */
  stacks: ImageStackModel[];
  open: boolean;
  onToggleOpen: () => void;
  onRemove: (shotKey: string) => void;
  onClear: () => void;
  onOpenStack: (shotKey: string) => void;
  onCopyToVault?: () => void;
}

/**
 * The selection dock. In its resting state it is a fixed-height bar holding the selected thumbnails in pick order,
 * cropped (never stretched) when they overflow, with a fade that says "there is more to the right". Clicking the bar
 * unrolls it into a list that covers the central area; the same control rolls it back without losing the selection.
 *
 * The two states share one element so the transition reads as the bar growing upward rather than a second dialog
 * appearing.
 */
export const SelectionDock: React.FC<SelectionDockProps> = ({
  stacks,
  open,
  onToggleOpen,
  onRemove,
  onClear,
  onOpenStack,
  onCopyToVault,
}) => {
  if (stacks.length === 0) return null;

  const barHeight = 72;
  return (
    <div
      data-testid="selection-dock"
      data-state={open ? 'expanded' : 'collapsed'}
      className="fixed z-30 flex flex-col overflow-hidden rounded-[6px] border transition-all duration-200 ease-out"
      style={{
        // `position: fixed` with left/right/width/margin keeps the dock inside the central area — clear of the
        // sidebar — without needing a positioned ancestor that the view layering would have to change for.
        left: SIDEBAR_WIDTH,
        right: 24,
        bottom: 20,
        top: open ? 72 : undefined,
        width: open ? undefined : `min(560px, calc(100vw - ${SIDEBAR_WIDTH + 48}px))`,
        marginLeft: 'auto',
        marginRight: open ? 0 : 'auto',
        height: open ? undefined : barHeight,
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-strong)',
        boxShadow: '0 8px 28px rgba(0,0,0,0.10)',
      }}
    >
      {/* Header: count, roll control, clear */}
      <div
        className="flex shrink-0 items-center gap-2 px-3"
        style={{ height: 32, borderBottom: open ? '1px solid var(--border-hairline)' : 'none' }}
      >
        <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
          {stacks.length} selected
        </span>
        <div className="flex-1" />
        {onCopyToVault && (
          <button
            type="button"
            data-testid="selection-dock-copy-to-vault"
            onClick={(e) => {
              e.stopPropagation();
              onCopyToVault();
            }}
            className="px-2 py-0.5 text-[11px] rounded-[5px] border bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
          >
            Copy to vault…
          </button>
        )}
        <button
          type="button"
          data-testid="selection-dock-toggle"
          onClick={(e) => {
            e.stopPropagation();
            onToggleOpen();
          }}
          className="px-2 py-0.5 text-[11px] rounded-[5px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
          style={{ color: 'var(--text-secondary)' }}
          title={open ? 'Collapse to bar' : 'Expand list'}
        >
          {open ? 'Collapse' : 'Expand'}
        </button>
        <button
          type="button"
          data-testid="selection-dock-clear"
          onClick={(e) => {
            e.stopPropagation();
            onClear();
          }}
          className="px-2 py-0.5 text-[11px] rounded-[5px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          Clear
        </button>
      </div>

      {open ? (
        <div className="flex-1 overflow-y-auto p-1.5 flex flex-col gap-0.5" data-testid="selection-dock-list">
          {stacks.map((stack, index) => {
            const isCloud = Boolean(
              stack.previewFile?.isDataless || (!stack.previewFile && stack.hasCloudOnlyFiles),
            );
            const thumbUrl =
              stack.previewFile && !isCloud
                ? `thumb://asset/${encodeURIComponent(stack.previewFile.fileId)}?size=grid`
                : null;
            return (
              <div
                key={stack.shotKey}
                className="group flex items-center gap-3 px-2.5 py-1.5 rounded-[5px] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                onClick={() => onOpenStack(stack.shotKey)}
              >
                <span
                  className="w-5 shrink-0 text-[10px] tabular-nums"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {index + 1}
                </span>
                <div className="h-9 w-9 shrink-0">
                  <ImageThumb
                    src={thumbUrl}
                    alt={stack.displayTitle}
                    isCloudOnly={isCloud}
                    size="sm"
                    emptyLabel="No picture"
                  />
                </div>
                <span className="min-w-0 flex-1 truncate text-[12px]" title={stack.displayTitle}>
                  {stack.displayTitle}
                </span>
                <button
                  type="button"
                  data-testid="selection-dock-remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(stack.shotKey);
                  }}
                  className="shrink-0 px-1 text-[13px] leading-none rounded-[4px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-[var(--state-selected)]"
                  style={{ color: 'var(--text-secondary)' }}
                  title="Remove from selection"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className="relative flex-1 cursor-pointer overflow-hidden px-3 py-1 transition-colors hover:bg-[var(--state-hover)]"
          onClick={onToggleOpen}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') onToggleOpen();
          }}
        >
          <div className="flex h-full items-center gap-2">
            {stacks.map((stack) => {
              const isCloud = Boolean(
                stack.previewFile?.isDataless || (!stack.previewFile && stack.hasCloudOnlyFiles),
              );
              const thumbUrl =
                stack.previewFile && !isCloud
                  ? `thumb://asset/${encodeURIComponent(stack.previewFile.fileId)}?size=grid`
                  : null;
              return (
                <div
                  key={stack.shotKey}
                  data-testid="selection-dock-thumb"
                  className="h-8 w-8 shrink-0 overflow-visible"
                  title={stack.displayTitle}
                >
                  <ImageThumb
                    src={thumbUrl}
                    alt={stack.displayTitle}
                    isCloudOnly={isCloud}
                    size="sm"
                    emptyLabel="No picture"
                  />
                </div>
              );
            })}
          </div>
          {/* Fade on the right: the row is cropped, never wrapped or stretched. */}
          <div
            className="pointer-events-none absolute inset-y-0 right-0 w-12"
            style={{
              background:
                'linear-gradient(to right, rgba(0,0,0,0) 0%, var(--surface-panel) 85%)',
            }}
          />
        </div>
      )}
    </div>
  );
};
