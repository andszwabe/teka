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
      style={{ backgroundColor: '#141414', color: '#f2f2f2' }}
    >
      {/* Top Loupe Bar */}
      <div className="min-h-12 px-5 py-2 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-baseline gap-3 min-w-0">
          <span className="font-editorial text-[19px] truncate">{stack.displayTitle}</span>
          <span className="text-[12px] tabular-nums shrink-0" style={{ color: '#a6a6a6' }}>
            {index + 1} / {stacks.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={showGamutWarning}
            onClick={() => setShowGamutWarning((v) => !v)}
            className={`h-7 px-2.5 text-[12px] border-0 rounded-[5px] cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white disabled:opacity-35 disabled:cursor-default ${
              showGamutWarning
                ? 'bg-white/20 text-white font-medium'
                : 'bg-transparent text-[#d4d4d4] hover:bg-white/10 hover:text-white'
            }`}
          >
            Gamut Warning
          </button>
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => index > 0 && onChangeStack(stacks[index - 1].shotKey)}
            className="h-7 px-2.5 text-[12px] border-0 rounded-[5px] bg-transparent text-[#d4d4d4] hover:bg-white/10 hover:text-white cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white disabled:opacity-35 disabled:cursor-default disabled:hover:bg-transparent"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={index >= stacks.length - 1}
            onClick={() =>
              index < stacks.length - 1 && onChangeStack(stacks[index + 1].shotKey)
            }
            className="h-7 px-2.5 text-[12px] border-0 rounded-[5px] bg-transparent text-[#d4d4d4] hover:bg-white/10 hover:text-white cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white disabled:opacity-35 disabled:cursor-default disabled:hover:bg-transparent"
          >
            Next
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-3 text-[12px] border-0 rounded-[5px] bg-white/12 text-white font-medium hover:bg-white/20 cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white"
          >
            Grid (G)
          </button>
        </div>
      </div>

      {/* Main Loupe Canvas */}
      <div className="flex-1 flex items-center justify-center p-8 min-h-0">
        {isCloudOnly ? (
          <div className="text-center" style={{ color: '#a6a6a6' }}>
            <div className="font-editorial text-[20px] mb-1" style={{ color: '#f2f2f2' }}>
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
          <div className="text-center" style={{ color: '#a6a6a6' }}>
            <div className="font-editorial text-[20px] mb-1" style={{ color: '#f2f2f2' }}>
              {stack.baseName}
            </div>
            <div className="text-[12px]">No visual preview available for this file type.</div>
          </div>
        )}
      </div>
    </div>
  );
};
