import React, { useEffect, useRef, useState } from 'react';
import { ONLY_IN_DRIVE_NEXT_STEP } from '../../shared/plain-words';
import type { ImageStack } from '../../shared/types';
import { hasOpenDialog } from './TopBar';

interface LoupeOverlayProps {
  stacks: ImageStack[];
  activeShotKey: string;
  onChangeStack: (shotKey: string) => void;
  onClose: () => void;
}

export const LoupeOverlay: React.FC<LoupeOverlayProps> = ({
  stacks,
  activeShotKey,
  onChangeStack,
  onClose,
}) => {
  const [showGamutWarning, setShowGamutWarning] = useState(false);
  const index = stacks.findIndex((s) => s.shotKey === activeShotKey);
  const stack = index >= 0 ? stacks[index] : null;

  // The large photo takes the keyboard, so Enter cannot press a button hidden behind it. Closing
  // gives the focus back. Read while rendering, before anything here can take it.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [focusedBefore] = useState(() =>
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null),
  );
  useEffect(() => {
    rootRef.current?.focus();
    return () => focusedBefore?.focus?.();
  }, [focusedBefore]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // The list of keyboard shortcuts can be open in front of the photo.
      if (hasOpenDialog()) return;
      const isF = e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (e.key === 'Escape' || e.key === ' ' || e.key.toLowerCase() === 'g' || isF) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowRight' && index >= 0 && index < stacks.length - 1) {
        e.preventDefault();
        onChangeStack(stacks[index + 1].shotKey);
      } else if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault();
        onChangeStack(stacks[index - 1].shotKey);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [index, stacks, onChangeStack, onClose]);

  if (!stack) return null;

  const preview = stack.previewFile;
  const isCloudOnly = Boolean(preview?.isDataless);
  const loupeUrl =
    preview && !isCloudOnly
      ? `thumb://asset/${encodeURIComponent(preview.fileId)}?size=loupe`
      : null;
  const gamutUrl =
    showGamutWarning && preview && !isCloudOnly
      ? `thumb://gamut/${encodeURIComponent(preview.fileId)}`
      : null;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-testid="loupe-overlay"
      className="fixed inset-0 z-50 flex flex-col outline-none"
      style={{ backgroundColor: 'var(--surface-app)' }}
    >
      {/* Top Loupe Bar */}
      <div
        className="h-12 px-5 border-b flex items-center justify-between shrink-0"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-baseline gap-3 min-w-0">
          <span className="font-editorial text-[19px] truncate">{stack.displayTitle}</span>
          <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {index + 1} / {stacks.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGamutWarning((v) => !v)}
            className="h-7 px-2.5 text-[12px] border cursor-pointer"
            style={{
              backgroundColor: showGamutWarning ? 'var(--accent-bg)' : 'var(--surface-app)',
              color: showGamutWarning ? 'var(--accent-fg)' : 'var(--text-primary)',
              borderColor: showGamutWarning ? 'var(--accent-bg)' : 'var(--border-hairline)',
            }}
          >
            Gamut Warning
          </button>
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => index > 0 && onChangeStack(stacks[index - 1].shotKey)}
            className="h-7 px-2.5 text-[12px] border cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface-app)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            Previous
          </button>
          <button
            type="button"
            disabled={index >= stacks.length - 1}
            onClick={() =>
              index < stacks.length - 1 && onChangeStack(stacks[index + 1].shotKey)
            }
            className="h-7 px-2.5 text-[12px] border cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface-app)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            Next
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-3 text-[12px] border cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-bg)',
              color: 'var(--accent-fg)',
              borderColor: 'var(--accent-bg)',
            }}
          >
            Grid (G)
          </button>
        </div>
      </div>

      {/* Main Loupe Canvas */}
      <div className="flex-1 flex items-center justify-center p-8 min-h-0">
        {isCloudOnly ? (
          <div className="text-center" style={{ color: 'var(--text-secondary)' }}>
            <div className="font-editorial text-[20px] mb-1">
              This photo is only in Google Drive.
            </div>
            <div className="text-[12px]">{ONLY_IN_DRIVE_NEXT_STEP}</div>
          </div>
        ) : loupeUrl ? (
          <div className="relative max-w-full max-h-full flex items-center justify-center">
            <img
              src={loupeUrl}
              alt={stack.displayTitle}
              className="max-w-full max-h-[calc(100vh-120px)] object-contain"
            />
            {gamutUrl && (
              <img
                src={gamutUrl}
                alt="Out-of-sRGB Gamut Warning Overlay"
                className="absolute inset-0 w-full h-full object-contain pointer-events-none"
              />
            )}
          </div>
        ) : (
          <div className="text-center" style={{ color: 'var(--text-secondary)' }}>
            <div className="font-editorial text-[20px] mb-1">{stack.baseName}</div>
            <div className="text-[12px]">No visual preview available for this file type.</div>
          </div>
        )}
      </div>
    </div>
  );
};
