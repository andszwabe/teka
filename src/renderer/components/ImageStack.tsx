import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { formatAssetRoleLabel, getAssetRoleBadgeLabel } from '../../shared/asset-roles';
import { formatStackComposition } from '../../shared/media-format';
import { resolveImageStackCornerRadius } from '../../shared/painting-corners';
import { ARTWORK_SHOT_VARIANTS } from '../../shared/shot-variants';
import type {
  ArtworkSummary,
  FileRecord,
  ImageStack as ImageStackModel,
} from '../../shared/types';
import { ARROW_CARD_FOCUS_CLASS } from '../lib/arrow-cards';
import { ImageCardCaption, ImageThumb } from './ImageThumb';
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
  labelMode?: 'full' | 'kind';
  showStackIndicators?: boolean;
  paintingCornerRadius?: boolean;
  artworkContext?: Pick<
    ArtworkSummary,
    'artworkInvNo' | 'artworkType' | 'artworkTypes' | 'widthCm' | 'heightCm'
  > | null;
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

export function formatShotKindLabel(
  stack: Pick<ImageStackModel, 'metadata' | 'parsed' | 'assetRole'>,
): string {
  const raw = stack.metadata?.shotVariant?.trim() || stack.parsed.shotVariant?.trim() || '';
  if (raw) {
    const lower = raw.toLowerCase();
    const known = ARTWORK_SHOT_VARIANTS.find(
      (opt) => opt.value.toLowerCase() === lower || opt.label.toLowerCase() === lower,
    );
    const label = known ? known.label : raw;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  if (stack.assetRole === 'exhibition_view') return 'Event View';
  if (stack.assetRole === 'accompanying_text') return 'Text';
  return 'Photo';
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
  labelMode = 'full',
  showStackIndicators = false,
  paintingCornerRadius = false,
  artworkContext = null,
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
  const thumbBorderRadius = paintingCornerRadius
    ? resolveImageStackCornerRadius(stack, artworkContext, preview)
    : null;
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
  const isTitleActive = selected || showFocusHighlight;
  const isKindOnly = labelMode === 'kind';
  const metaLine =
    [stack.year, medium, stack.parsed.dimensionsRaw].filter(Boolean).join(' · ') || stack.baseName;
  const captionTitle = isKindOnly ? formatShotKindLabel(stack) : stack.displayTitle;
  const captionMetaLine = isKindOnly ? undefined : metaLine;
  const captionMetaTitle = isKindOnly ? undefined : stack.baseName;
  const captionSubLine = isKindOnly
    ? stack.files.length > 1
      ? compositionCountLabel(stack.files.length)
      : undefined
    : !compact
      ? `${compositionCountLabel(stack.files.length)}${
          stack.eventShotCount != null && stack.eventShotCount > 0
            ? ` · ${stack.eventShotCount} ${stack.eventShotCount === 1 ? 'event' : 'events'}`
            : ''
        }`
      : undefined;
  const hasPartialCloud = stack.hasCloudOnlyFiles && !isCloudPlaceholder;
  const notice =
    badgeLabel || hasPartialCloud ? (
      <>
        {badgeLabel && <span style={{ color: 'var(--text-muted)' }}>{badgeLabel}</span>}
        {hasPartialCloud && (
          <span
            title="Some files of this shot are only in Google Drive. To use them here, make them available offline in Google Drive."
            className="inline-flex items-center"
            style={{ color: 'var(--text-muted)' }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.2 4 4 0 0 0 6.5 19Z" />
            </svg>
          </span>
        )}
      </>
    ) : undefined;

  const fallbackContent = previewText ? (
    <div
      data-testid="stack-text-preview"
      className={`w-[84%] h-[94%] flex flex-col justify-between text-left overflow-hidden ${
        compact ? 'pt-3 px-2 pb-1.5' : 'pt-4 px-3 pb-2.5'
      }`}
      style={{
        borderRadius: 'var(--thumb-radius)',
        boxShadow: 'var(--thumb-shadow)',
        backgroundColor: 'var(--surface-panel)',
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
  ) : stack.assetRole === 'accompanying_text' ? (
    <div
      className={`flex flex-col items-center gap-1 text-center ${compact ? 'px-1.5' : 'px-4 gap-1.5'}`}
    >
      <span
        className={`${compact ? 'text-[9px]' : 'text-[11px]'} font-medium tracking-[0.08em]`}
        style={{ color: 'var(--text-secondary)' }}
      >
        {primaryExt}
      </span>
      {!compact && (
        <span className="text-[11px] truncate max-w-full" style={{ color: 'var(--text-muted)' }}>
          {formatAssetRoleLabel(stack.assetRole, 'long')}
        </span>
      )}
    </div>
  ) : undefined;

  const overlayContent = (
    <>
      {draggable && (
        <span
          data-testid="stack-drag-handle"
          title="Drag to reorder"
          aria-hidden="true"
          className="absolute top-1.5 left-1.5 z-10 h-5 w-5 rounded-full flex items-center justify-center pointer-events-none transition-opacity opacity-0 group-hover:opacity-100 group-focus:opacity-100 group-focus-within:opacity-100"
          style={{
            backgroundColor: 'var(--surface-panel)',
            boxShadow: 'var(--thumb-shadow)',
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
          className={`absolute top-1.5 right-1.5 z-10 h-5 w-5 rounded-full border-0 flex items-center justify-center transition-opacity cursor-pointer ${
            selected || selectionMode
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
          }`}
          style={{
            backgroundColor: selected ? 'var(--text-primary)' : 'var(--surface-panel)',
            boxShadow: 'var(--thumb-shadow)',
          }}
        >
          {selected && (
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path
                d="M2.5 6.4 4.8 8.7 9.5 3.9"
                fill="none"
                stroke="var(--surface-panel)"
                strokeWidth="1.6"
              />
            </svg>
          )}
        </button>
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
          className={`absolute z-10 rounded-full border-0 flex items-center justify-center transition-opacity cursor-pointer ${
            compact ? 'bottom-1 left-1 p-1' : 'bottom-1.5 left-1.5 p-1.5'
          } ${
            stackPopoutOpen
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
          }`}
          style={{
            backgroundColor: 'var(--surface-panel)',
            boxShadow: 'var(--thumb-shadow)',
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
          className={`absolute rounded-full border-0 tabular-nums ${
            compact ? 'bottom-1 right-1 px-1.5 py-0 text-[8px]' : 'bottom-1.5 right-1.5 px-2 py-0.5 text-[10px]'
          }`}
          style={{
            backgroundColor: 'var(--surface-panel)',
            boxShadow: 'var(--thumb-shadow)',
            color: 'var(--text-secondary)',
          }}
        >
          {stack.files.length} files
        </span>
      )}
    </>
  );

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="stack-card"
      data-label-mode={labelMode}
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
      className={`group relative flex flex-col rounded-[6px] text-center bg-transparent border-0 overflow-visible min-w-0 select-none ${
        draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
      } ${ARROW_CARD_FOCUS_CLASS} transition-opacity`}
      style={{
        opacity: isDragging ? 0.45 : undefined,
        outline: isDropTarget ? '2px solid var(--text-primary)' : undefined,
        outlineOffset: isDropTarget ? '2px' : undefined,
      }}
    >
      <ImageThumb
        src={thumbUrl}
        alt={stack.displayTitle}
        isCloudOnly={isCloudPlaceholder}
        compact={compact}
        borderRadius={thumbBorderRadius}
        emptyLabel="No picture"
        fallback={fallbackContent}
        overlay={overlayContent}
      />

      <ImageCardCaption
        title={captionTitle}
        serifTitle={false}
        compact={compact}
        active={isTitleActive}
        focusFill={false}
        metaLine={captionMetaLine}
        metaTitle={captionMetaTitle}
        subLine={captionSubLine}
        subLineTestId="stack-composition"
        subLineTitle={compositionLabel ?? undefined}
        notice={notice}
      />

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
