import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { formatAssetRoleLabel, getAssetRoleBadgeLabel } from '../../shared/asset-roles';
import { formatStackComposition } from '../../shared/media-format';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import type { FileRecord, ImageStack as ImageStackModel } from '../../shared/types';
import { ARROW_CARD_FOCUS_CLASS } from '../lib/arrow-cards';
import {
  createShotStackButtonClickHandler,
  getShotStackCoverIndex,
  ShotStackPopout,
} from './ShotStackPopout';

interface ImageStackProps {
  stack: ImageStackModel;
  /** The page moves the focus between its cards with the arrow keys (`useArrowCards`). */
  arrowCard?: boolean;
  selected: boolean;
  focused?: boolean;
  selectionMode?: boolean;
  compact?: boolean;
  showStackIndicators?: boolean;
  textPreview?: string | null;
  onSelect: (e: React.MouseEvent) => void;
  /** Adds the artwork to the multi-selection without opening it. */
  onToggleSelect?: () => void;
  onOpenLoupe: () => void;
  draggable?: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  onDragStart?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd?: (e: React.DragEvent<HTMLDivElement>) => void;
}

const MAX_TEXT_SNIPPET_CACHE = 200;
const textSnippetCache = new Map<string, string | null>();
let textSnippetCacheEpoch = 0;
const textSnippetCacheListeners = new Set<() => void>();

function subscribeTextSnippetCache(listener: () => void): () => void {
  textSnippetCacheListeners.add(listener);
  return () => {
    textSnippetCacheListeners.delete(listener);
  };
}

function getTextSnippetCacheEpoch(): number {
  return textSnippetCacheEpoch;
}

function cacheTextSnippet(key: string, value: string | null): void {
  if (textSnippetCache.has(key)) {
    textSnippetCache.delete(key);
  } else if (textSnippetCache.size >= MAX_TEXT_SNIPPET_CACHE) {
    const oldest = textSnippetCache.keys().next().value;
    if (oldest !== undefined) textSnippetCache.delete(oldest);
  }
  textSnippetCache.set(key, value);
}

/** One stack is one shot; the files inside it are images — never call them shots. */
export function compositionCountLabel(imageCount: number): string {
  return `${imageCount} ${imageCount === 1 ? 'image' : 'images'}`;
}

export function buildTextSnippetCacheKey(
  file: Pick<FileRecord, 'fileId' | 'stMtimeMs' | 'stSize'>,
): string {
  return `${file.fileId}:${file.stMtimeMs}:${file.stSize}`;
}

export function getTextSnippetCacheSize(): number {
  return textSnippetCache.size;
}

export function clearTextSnippetCache(): void {
  textSnippetCache.clear();
  textSnippetCacheEpoch += 1;
  for (const listener of textSnippetCacheListeners) {
    listener();
  }
}

export async function loadCardTextSnippet(
  file: Pick<FileRecord, 'fileId' | 'stMtimeMs' | 'stSize'>,
  readSnippet: (fileId: string) => Promise<{ content: string | null } | null | undefined>,
): Promise<string | null> {
  const key = buildTextSnippetCacheKey(file);
  if (textSnippetCache.has(key)) {
    return textSnippetCache.get(key) ?? null;
  }
  const epochAtStart = textSnippetCacheEpoch;
  const res = await readSnippet(file.fileId);
  const formatted = formatCardTextPreview(res?.content);
  if (textSnippetCacheEpoch === epochAtStart) {
    cacheTextSnippet(key, formatted);
  }
  return formatted;
}

export function findPreviewableTextFile(stack: ImageStackModel): FileRecord | null {
  if (stack.previewFile) return null;
  return (
    stack.files.find((f) => {
      const ext = f.extension.toLowerCase();
      return ext === '.txt' || ext === '.md';
    }) ?? null
  );
}

export function formatCardTextPreview(
  raw: string | null | undefined,
  maxChars = 320,
): string | null {
  if (!raw) return null;
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
  if (!normalized) return null;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

export const ImageStack: React.FC<ImageStackProps> = ({
  stack,
  arrowCard = false,
  selected,
  focused = false,
  selectionMode = false,
  compact = false,
  showStackIndicators = false,
  textPreview,
  onSelect,
  onToggleSelect,
  onOpenLoupe,
  draggable = false,
  isDragging = false,
  isDropTarget = false,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const [stackPopoutOpen, setStackPopoutOpen] = useState(false);
  const [stackPopoutIndex, setStackPopoutIndex] = useState(0);
  // D-147: the cover is a preference, so the card shows the chosen file immediately after the save
  // succeeds — before any parent list refresh — and clears it when the stored cover changes.
  const [coverOverride, setCoverOverride] = useState<string | null>(null);
  useEffect(() => {
    setCoverOverride(null);
  }, [stack.shotKey, stack.previewFile?.fileId]);
  const badgeLabel = getAssetRoleBadgeLabel(stack.assetRole);
  const preview =
    (coverOverride ? stack.files.find((file) => file.fileId === coverOverride) : null) ??
    stack.previewFile;
  const stackForPopout = preview === stack.previewFile ? stack : { ...stack, previewFile: preview };
  const textFile = findPreviewableTextFile(stack);
  const isCloudPlaceholder = Boolean(
    preview?.isDataless ||
      (!preview && stack.files.length > 0 && stack.files.every((f) => f.isDataless)),
  );
  const thumbUrl =
    preview && !isCloudPlaceholder
      ? `thumb://asset/${encodeURIComponent(preview.fileId)}?size=grid`
      : null;
  const cacheEpoch = useSyncExternalStore(
    subscribeTextSnippetCache,
    getTextSnippetCacheEpoch,
    getTextSnippetCacheEpoch,
  );
  const textCacheKey =
    textFile && !textFile.isDataless ? buildTextSnippetCacheKey(textFile) : null;
  const loadedKey = textCacheKey ? `${textCacheKey}#${cacheEpoch}` : null;
  const canLoadText = Boolean(loadedKey && !isCloudPlaceholder && textPreview === undefined);
  const [loadedSnippet, setLoadedSnippet] = useState<{
    key: string;
    text: string | null;
  } | null>(() =>
    textCacheKey && loadedKey && textSnippetCache.has(textCacheKey)
      ? { key: loadedKey, text: textSnippetCache.get(textCacheKey) ?? null }
      : null,
  );

  useEffect(() => {
    if (!canLoadText || !textFile || !textCacheKey || !loadedKey) return;
    if (textSnippetCache.has(textCacheKey)) {
      setLoadedSnippet({ key: loadedKey, text: textSnippetCache.get(textCacheKey) ?? null });
      return;
    }
    const readSnippet =
      typeof window !== 'undefined' ? window.teka?.readTextSnippet : undefined;
    if (typeof readSnippet !== 'function') return;
    let active = true;
    void loadCardTextSnippet(textFile, readSnippet)
      .then((formatted) => {
        if (!active) return;
        setLoadedSnippet({ key: loadedKey, text: formatted });
      })
      .catch(() => {
        if (!active) return;
        setLoadedSnippet({ key: loadedKey, text: null });
      });
    return () => {
      active = false;
    };
  }, [canLoadText, textFile, textCacheKey, loadedKey]);

  const previewText =
    textPreview !== undefined
      ? formatCardTextPreview(textPreview)
      : textCacheKey && loadedKey
        ? loadedSnippet?.key === loadedKey
          ? loadedSnippet.text
          : textSnippetCache.get(textCacheKey) ?? null
        : null;

  const medium =
    stack.metadata?.artworks?.[0]?.medium?.trim() ||
    stack.metadata?.artworks?.[0]?.media?.join(' · ') ||
    null;
  const primaryExt = stack.files[0]?.extension.replace(/^\./, '').toUpperCase() || 'FILE';
  const compositionLabel = formatStackComposition(stack.files);
  const showFocusHighlight = focused && !selected && !selectionMode;

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="stack-card"
      data-focused={focused ? 'true' : 'false'}
      data-selected={selected ? 'true' : 'false'}
      data-selection-mode={selectionMode ? 'true' : 'false'}
      data-role={stack.assetRole}
      data-shot-key={stack.shotKey}
      data-arrow-card={arrowCard ? 'true' : undefined}
      data-stack-order={stack.stackOrder != null ? String(stack.stackOrder) : ''}
      draggable={draggable || undefined}
      data-dragging={isDragging ? 'true' : undefined}
      data-drop-target={isDropTarget ? 'true' : undefined}
      onClick={(e) => onSelect(e)}
      onDoubleClick={onOpenLoupe}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          onOpenLoupe();
        }
      }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`group relative flex flex-col border ${
        draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
      } select-none ${
        arrowCard ? ARROW_CARD_FOCUS_CLASS : 'outline-none'
      } transition-colors min-w-0 overflow-hidden`}
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: selected ? 'var(--text-primary)' : showFocusHighlight ? 'var(--border-strong)' : 'var(--border-hairline)',
        boxShadow: selected ? 'inset 0 0 0 1px var(--text-primary)' : showFocusHighlight ? 'inset 0 0 0 1px var(--border-strong)' : 'none',
        opacity: isDragging ? 0.45 : undefined,
        outline: isDropTarget ? '2px solid var(--text-primary)' : undefined,
        outlineOffset: isDropTarget ? '-2px' : undefined,
      }}
    >
      {/* Thumbnail Viewport */}
      <div
        className="relative w-full aspect-square flex items-center justify-center overflow-hidden"
        style={{ backgroundColor: 'transparent' }}
      >
        {draggable && !badgeLabel && (
          <span
            data-testid="stack-drag-handle"
            title="Drag to reorder"
            aria-hidden="true"
            className={`absolute top-2 left-2 z-10 p-0.5 border pointer-events-none transition-opacity ${
              compact ? 'opacity-40' : 'opacity-50 group-hover:opacity-100'
            }`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-muted)',
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <circle cx="3" cy="2" r="1" />
              <circle cx="7" cy="2" r="1" />
              <circle cx="3" cy="5" r="1" />
              <circle cx="7" cy="5" r="1" />
              <circle cx="3" cy="8" r="1" />
              <circle cx="7" cy="8" r="1" />
            </svg>
          </span>
        )}

        {onToggleSelect && (
          <button
            type="button"
            draggable={false}
            data-testid="stack-checkbox"
            data-checked={selected ? 'true' : 'false'}
            aria-pressed={selected}
            aria-label={selected ? 'Remove from selection' : 'Add to selection'}
            title={selected ? 'Remove from selection' : 'Add to selection'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect();
            }}
            className={`absolute top-2 right-2 z-10 h-4 w-4 border transition-opacity ${
              selected || selectionMode ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
            }`}
            style={{
              borderColor: 'var(--text-primary)',
              backgroundColor: selected ? 'var(--text-primary)' : 'var(--surface-panel)',
            }}
          >
            {selected && (
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d="M2.5 6.4 4.8 8.7 9.5 3.9" fill="none" stroke="var(--surface-panel)" strokeWidth="1.6" />
              </svg>
            )}
          </button>
        )}

        {isCloudPlaceholder ? (
          <div
            title={ONLY_IN_DRIVE_HELP}
            className="flex flex-col items-center gap-2 px-2 text-center"
            style={{ color: 'var(--text-muted)' }}
          >
            {/* Subtle outline monochrome cloud SVG */}
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.2 4 4 0 0 0 6.5 19Z" />
            </svg>
            <span className="text-[11px] tracking-[0.04em] uppercase">{ONLY_IN_DRIVE_LABEL}</span>
          </div>
        ) : thumbUrl && !imgFailed ? (
          <img
            src={thumbUrl}
            alt={stack.displayTitle}
            decoding="async"
            draggable={false}
            onError={() => setImgFailed(true)}
            className={`w-full h-full object-contain ${compact ? 'p-1' : 'p-2'}`}
          />
        ) : previewText ? (
          <div
            data-testid="stack-text-preview"
            className={`w-full h-full flex flex-col justify-between text-left overflow-hidden ${
              compact ? 'pt-5 px-2 pb-1.5' : 'pt-8 px-3 pb-2.5'
            }`}
            style={{
              backgroundColor: 'var(--surface-app)',
              color: 'var(--text-secondary)',
            }}
          >
            <p
              className={`m-0 whitespace-pre-wrap break-words overflow-hidden ${
                compact
                  ? 'text-[9px] leading-[1.35] line-clamp-5'
                  : 'text-[11px] leading-[1.45] line-clamp-8'
              }`}
            >
              {previewText}
            </p>
            {!compact && (
              <span
                className="self-end text-[9px] uppercase tracking-[0.08em] shrink-0 pt-1"
                style={{ color: 'var(--text-muted)' }}
              >
                {primaryExt}
              </span>
            )}
          </div>
        ) : (
          <div
            className={`flex flex-col items-center gap-1 text-center ${compact ? 'px-1.5 pt-3' : 'px-4 gap-1.5'}`}
          >
            <span
              className={`${compact ? 'text-[9px] px-1.5 py-0' : 'text-[11px] px-2 py-0.5'} font-medium tracking-[0.08em] border`}
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-secondary)',
              }}
            >
              {primaryExt}
            </span>
            {!compact && (
              <span className="text-[11px] truncate max-w-full" style={{ color: 'var(--text-muted)' }}>
                {stack.assetRole === 'accompanying_text'
                  ? formatAssetRoleLabel(stack.assetRole, 'long')
                  : 'No Preview'}
              </span>
            )}
          </div>
        )}

        {/* Restrained monochrome badge ONLY for Unclassified, Text, or Conflict (never stack count noise) */}
        {badgeLabel && (
          <span
            className={`absolute border uppercase truncate ${
              compact
                ? 'top-1 left-1 px-1 py-0 text-[8px] tracking-[0.04em] max-w-[calc(100%-8px)]'
                : 'top-2 left-2 px-1.5 py-0.5 text-[10px] tracking-[0.06em] max-w-[calc(100%-16px)]'
            }`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {badgeLabel}
          </span>
        )}

        {/* Subtle outline cloud indicator if any constituent file is cloud-only */}
        {stack.hasCloudOnlyFiles && !isCloudPlaceholder && (
          <span
            title="Some files of this shot are only in Google Drive. To use them here, make them available offline in Google Drive."
            className="absolute top-2 right-2 p-1 border"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.2 4 4 0 0 0 6.5 19Z" />
            </svg>
          </span>
        )}

        {/* Hover/focus-only: open the shot's own window of every file it holds. */}
        {stack.files.length > 1 && (
          <button
            type="button"
            draggable={false}
            data-testid="shot-stack-button"
            title="Show all images in this Shot"
            aria-label="Show all images in this Shot"
            onClick={createShotStackButtonClickHandler(() => {
              setStackPopoutIndex(getShotStackCoverIndex(stack));
              setStackPopoutOpen(true);
            })}
            onMouseDown={(e) => e.stopPropagation()}
            className={`absolute z-10 border transition-opacity ${
              compact ? 'bottom-1 left-1 p-0.5' : 'bottom-2 left-2 p-1'
            } ${
              stackPopoutOpen
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
            }`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            <svg
              width={compact ? 11 : 13}
              height={compact ? 11 : 13}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              aria-hidden="true"
            >
              <rect x="5" y="2" width="9" height="9" />
              <path d="M11 11v3H2V5h3" />
            </svg>
          </button>
        )}

        {/* Optional stack file-count indicator (off by default; toggled in Advanced Settings) */}
        {showStackIndicators && stack.files.length > 1 && (
          <span
            data-testid="stack-count-indicator"
            title={`${stack.files.length} files in this shot`}
            className={`absolute border tabular-nums ${
              compact
                ? 'bottom-1 right-1 px-1 py-0 text-[8px]'
                : 'bottom-2 right-2 px-1.5 py-0.5 text-[10px]'
            }`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            {stack.files.length} files
          </span>
        )}
      </div>

      {/* Card Caption */}
      <div className={`${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'} flex flex-col gap-0.5 min-w-0`}>
        <div
          className={`${compact ? 'text-[11px]' : 'text-[13px]'} font-medium truncate`}
          title={stack.displayTitle}
        >
          {stack.displayTitle}
        </div>
        <div
          className={`${compact ? 'text-[10px]' : 'text-[11px]'} truncate tabular-nums`}
          style={{ color: 'var(--text-secondary)' }}
          title={stack.baseName}
        >
          {[stack.year, medium, stack.parsed.dimensionsRaw].filter(Boolean).join(' · ') ||
            stack.baseName}
        </div>
        {!compact && (
          <div
            data-testid="stack-composition"
            className="text-[10px] truncate tabular-nums"
            style={{ color: 'var(--text-muted)' }}
            title={compositionLabel ?? undefined}
          >
            {compositionCountLabel(stack.files.length)}
            {stack.eventShotCount != null && stack.eventShotCount > 0
              ? ` · ${stack.eventShotCount} ${stack.eventShotCount === 1 ? 'event' : 'events'}`
              : ''}
          </div>
        )}
      </div>

      {stackPopoutOpen && (
        <ShotStackPopout
          stack={stackForPopout}
          selectedIndex={stackPopoutIndex}
          onSelectIndex={setStackPopoutIndex}
          onClose={() => setStackPopoutOpen(false)}
          onSetCover={async (fileId) => {
            if (typeof window === 'undefined' || typeof window.teka?.setShotCover !== 'function') {
              setCoverOverride(fileId);
              return;
            }
            const updated = await window.teka.setShotCover(stack.shotKey, fileId);
            if (!updated) {
              throw new Error('Could not change cover.');
            }
            setCoverOverride(fileId);
          }}
        />
      )}
    </div>
  );
};
