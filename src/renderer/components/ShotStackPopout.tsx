import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatAssetRoleLabel } from '../../shared/asset-roles';
import { formatPixelDimensions } from '../../shared/media-format';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import { canServeAsShotCover } from '../../shared/shot-cover';
import type { FileRecord, ImageStack } from '../../shared/types';

export interface ShotStackPopoutProps {
  stack: ImageStack;
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
  /** D-147: persist the owner's cover choice; `null` restores the automatic pick. */
  onSetCover?: (fileId: string | null) => void | Promise<void>;
}

export const SHOT_STACK_FILE_MIME = 'application/x-teka-file-id';
const COVER_CONFIRMATION_MS = 6000;

/** The file the grid currently shows first is the shot's cover. */
export function isShotStackCoverFile(
  stack: ImageStack,
  file: FileRecord,
  coverFileId: string | null | undefined = stack.previewFile?.fileId,
): boolean {
  return Boolean(coverFileId && coverFileId === file.fileId);
}

/**
 * D-147: the pop-out always presents the cover in the first slot, every other file in its
 * existing order. Selection indexes refer to this displayed order.
 */
export function orderShotStackFilesForCover(
  stack: ImageStack,
  coverFileId: string | null | undefined = stack.previewFile?.fileId,
): FileRecord[] {
  if (!coverFileId) return stack.files;
  const index = stack.files.findIndex((file) => file.fileId === coverFileId);
  if (index < 0) return stack.files;
  if (index === 0) return stack.files;
  const ordered = [...stack.files];
  const [cover] = ordered.splice(index, 1);
  ordered.unshift(cover);
  return ordered;
}

export function getShotStackCoverIndex(stack: ImageStack): number {
  const ordered = orderShotStackFilesForCover(stack);
  const index = ordered.findIndex((file) => file.fileId === stack.previewFile?.fileId);
  return index >= 0 ? index : 0;
}

export function clampShotStackIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.round(index), 0), count - 1);
}

export function formatShotStackCounter(index: number, count: number): string {
  return `${clampShotStackIndex(index, count) + 1} of ${count}`;
}

/**
 * D-147: dragging only ever promotes into the first slot. Returns the file id to store as the
 * cover, or `null` when the drop changes nothing (wrong slot, cover itself, unknown file).
 */
export function resolveShotStackCoverDrop(
  targetIndex: number,
  sourceFileId: string | null | undefined,
  stack: ImageStack,
  coverFileId: string | null | undefined = stack.previewFile?.fileId,
): string | null {
  if (targetIndex !== 0) return null;
  if (!sourceFileId) return null;
  if (sourceFileId === coverFileId) return null;
  const file = stack.files.find((candidate) => candidate.fileId === sourceFileId);
  if (!file || !canServeAsShotCover(file)) return null;
  return sourceFileId;
}

/** Canva-style drag handler: one pure call decides, the caller persists and re-orders. */
export function handleShotStackTileDrop(
  targetIndex: number,
  sourceFileId: string | null | undefined,
  stack: ImageStack,
  onMakeCover: (fileId: string) => void,
  coverFileId: string | null | undefined = stack.previewFile?.fileId,
): boolean {
  const cover = resolveShotStackCoverDrop(targetIndex, sourceFileId, stack, coverFileId);
  if (!cover) return false;
  onMakeCover(cover);
  return true;
}

export function buildShotStackMakeCoverButtonProps(
  file: FileRecord,
  onMakeCover: () => void,
): {
  type: 'button';
  onClick: () => void;
  title: string;
  'aria-label': string;
} {
  return {
    type: 'button',
    onClick: onMakeCover,
    title: `Make ${file.fileNameNfc} the cover`,
    'aria-label': `Make ${file.fileNameNfc} the cover`,
  };
}

export interface ShotStackPopoutKeyResult {
  handled: boolean;
  close: boolean;
  index: number;
}

/** Escape closes; arrows move the highlighted image without leaving the pop-out. */
export function reduceShotStackPopoutKey(
  key: string,
  index: number,
  count: number,
): ShotStackPopoutKeyResult {
  const safeIndex = clampShotStackIndex(index, count);
  if (key === 'Escape') {
    return { handled: true, close: true, index: safeIndex };
  }
  if (key === 'ArrowRight') {
    return { handled: true, close: false, index: clampShotStackIndex(safeIndex + 1, count) };
  }
  if (key === 'ArrowLeft') {
    return { handled: true, close: false, index: clampShotStackIndex(safeIndex - 1, count) };
  }
  return { handled: false, close: false, index: safeIndex };
}

export interface ShotStackPopoutKeyboardEvent {
  key: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface ShotStackPopoutKeyboardWindow {
  addEventListener: (
    type: 'keydown',
    listener: (event: ShotStackPopoutKeyboardEvent) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (event: ShotStackPopoutKeyboardEvent) => void,
    options?: boolean,
  ) => void;
}

/**
 * Capture-phase listener so Esc/arrows reach the pop-out before the grid underneath reacts.
 * Returns the detach function, mirroring the loupe and settings overlays.
 */
export function attachShotStackPopoutKeyListener(
  win: ShotStackPopoutKeyboardWindow | null | undefined,
  index: number,
  count: number,
  onClose: () => void,
  onSelectIndex: (index: number) => void,
): () => void {
  if (!win) return () => {};
  const handleKey = (event: ShotStackPopoutKeyboardEvent) => {
    const result = reduceShotStackPopoutKey(event.key, index, count);
    if (!result.handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (result.close) {
      onClose();
      return;
    }
    if (result.index !== index) onSelectIndex(result.index);
  };
  win.addEventListener('keydown', handleKey, true);
  return () => win.removeEventListener('keydown', handleKey, true);
}

/** A click on the overlay itself closes; clicks on the tiles inside it do not. */
export function handleShotStackBackdropClick(
  event: { target: unknown; currentTarget: unknown },
  onClose: () => void,
): boolean {
  if (event.target === event.currentTarget) {
    onClose();
    return true;
  }
  return false;
}

export function buildShotStackCloseButtonProps(onClose: () => void): {
  type: 'button';
  onClick: () => void;
  title: string;
  'aria-label': string;
} {
  return {
    type: 'button',
    onClick: onClose,
    title: 'Close',
    'aria-label': 'Close',
  };
}

/**
 * The stack button sits inside the card's click-to-focus target, so opening the pop-out must
 * stop the click before the card turns it into a selection/focus change.
 */
export function createShotStackButtonClickHandler(
  open: () => void,
): (event: { preventDefault?: () => void; stopPropagation?: () => void }) => void {
  return (event) => {
    event.preventDefault?.();
    event.stopPropagation?.();
    open();
  };
}

function ShotStackTile({
  file,
  cover,
  active,
  dragging,
  coverSlotActive,
  onSelect,
  onMakeCover,
  onDragStart,
  onDragEnd,
  onDragOverCoverSlot,
  onDragLeaveCoverSlot,
  onDropCoverSlot,
}: {
  file: FileRecord;
  cover: boolean;
  active: boolean;
  dragging: boolean;
  coverSlotActive: boolean;
  onSelect: () => void;
  onMakeCover: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onDragOverCoverSlot: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeaveCoverSlot: () => void;
  onDropCoverSlot: (event: React.DragEvent<HTMLDivElement>) => void;
}): React.JSX.Element {
  const dimensions = formatPixelDimensions(file.pixelWidth, file.pixelHeight);
  const extension = file.extension.replace(/^\./, '').toUpperCase() || 'FILE';
  const roleLabel = formatAssetRoleLabel(file.assetRole);
  const promotable = !cover && canServeAsShotCover(file);
  const previewUrl = file.isDataless
    ? null
    : `thumb://asset/${encodeURIComponent(file.fileId)}?size=loupe`;

  return (
    <div
      data-testid="shot-stack-tile"
      data-file-id={file.fileId}
      data-cover={cover ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      data-cover-slot={cover ? 'true' : 'false'}
      role="group"
      aria-label={file.fileNameNfc}
      draggable={promotable}
      onDragStart={(event) => {
        if (!promotable) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.setData(SHOT_STACK_FILE_MIME, file.fileId);
        event.dataTransfer.effectAllowed = 'move';
        onDragStart(event);
      }}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        if (cover) onDragOverCoverSlot(event);
      }}
      onDragLeave={() => {
        if (cover) onDragLeaveCoverSlot();
      }}
      onDrop={(event) => {
        if (cover) onDropCoverSlot(event);
      }}
      className="group relative flex flex-col min-h-0 text-left overflow-hidden border transition-opacity"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: active
          ? 'var(--text-primary)'
          : coverSlotActive
            ? 'var(--text-primary)'
            : 'var(--border-hairline)',
        boxShadow: active
          ? 'inset 0 0 0 1px var(--text-primary)'
          : coverSlotActive
            ? 'inset 0 0 0 2px var(--text-primary)'
            : 'none',
        opacity: dragging ? 0.45 : 1,
        cursor: cover ? 'default' : 'grab',
      }}
    >
      <button
        type="button"
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.key === 'c' || event.key === 'C') {
            event.preventDefault();
            event.stopPropagation();
            onMakeCover();
          }
        }}
        className="relative flex flex-1 min-h-0 flex-col text-left"
      >
        <div
          className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden"
          style={{ backgroundColor: 'var(--surface-app)' }}
        >
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={file.fileNameNfc}
              decoding="async"
              draggable={false}
              className="max-w-full max-h-full object-contain"
            />
          ) : (
            <span
              title={file.isDataless ? ONLY_IN_DRIVE_HELP : undefined}
              className="text-[11px] uppercase tracking-[0.06em] px-2 text-center"
              style={{ color: 'var(--text-muted)' }}
            >
              {file.isDataless ? ONLY_IN_DRIVE_LABEL : 'No Preview'}
            </span>
          )}
          {cover && (
            <span
              data-testid="shot-stack-cover"
              className="absolute top-2 left-2 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.06em] border"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--text-primary)',
                color: 'var(--text-primary)',
              }}
            >
              Cover
            </span>
          )}
        </div>
        <div className="px-2 py-1.5 flex flex-col gap-0.5 min-w-0 shrink-0">
          <div
            className="text-[12px] truncate"
            style={{ color: 'var(--text-primary)' }}
            title={file.fileNameNfc}
          >
            {file.fileNameNfc}
          </div>
          <div
            className="text-[10px] truncate tabular-nums"
            style={{ color: 'var(--text-secondary)' }}
            title={[dimensions, roleLabel, extension].filter(Boolean).join(' · ')}
          >
            {[dimensions, `${roleLabel} · ${extension}`].filter(Boolean).join(' · ')}
          </div>
        </div>
      </button>
      {promotable && (
        <button
          {...buildShotStackMakeCoverButtonProps(file, onMakeCover)}
          data-testid="shot-stack-make-cover"
          className="absolute top-2 right-2 px-1.5 py-0.5 text-[10px] border opacity-0 pointer-events-auto focus-visible:opacity-100 group-hover:opacity-100"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          Make cover
        </button>
      )}
    </div>
  );
}

export const ShotStackPopout: React.FC<ShotStackPopoutProps> = ({
  stack,
  selectedIndex,
  onSelectIndex,
  onClose,
  onSetCover,
}) => {
  const [coverFileId, setCoverFileId] = useState<string | null>(
    stack.previewFile?.fileId ?? null,
  );
  const [draggingFileId, setDraggingFileId] = useState<string | null>(null);
  const [coverSlotActive, setCoverSlotActive] = useState(false);
  const [confirmation, setConfirmation] = useState<{ previousFileId: string | null } | null>(
    null,
  );
  const [coverError, setCoverError] = useState<string | null>(null);
  const coverRequestSeqRef = useRef(0);
  const confirmationTimer = useRef<number | null>(null);

  // A parent refresh (or a different shot) is the new truth.
  useEffect(() => {
    setCoverFileId(stack.previewFile?.fileId ?? null);
    setCoverError(null);
  }, [stack.shotKey, stack.previewFile?.fileId]);

  useEffect(() => {
    if (!confirmation) return;
    if (typeof window === 'undefined') return;
    confirmationTimer.current = window.setTimeout(() => {
      setConfirmation(null);
    }, COVER_CONFIRMATION_MS);
    return () => {
      if (confirmationTimer.current !== null) {
        clearTimeout(confirmationTimer.current);
        confirmationTimer.current = null;
      }
    };
  }, [confirmation]);

  const files = orderShotStackFilesForCover(stack, coverFileId);
  const index = clampShotStackIndex(selectedIndex, files.length);

  useEffect(
    () =>
      attachShotStackPopoutKeyListener(
        window,
        index,
        files.length,
        onClose,
        onSelectIndex,
      ),
    [index, files.length, onSelectIndex, onClose],
  );

  const chooseCover = (fileId: string) => {
    const previousFileId = coverFileId ?? stack.previewFile?.fileId ?? null;
    const chosenFile = stack.files.find((file) => file.fileId === fileId);
    if (!chosenFile || !canServeAsShotCover(chosenFile)) return;
    if (fileId === coverFileId) return;
    setDraggingFileId(null);
    setCoverSlotActive(false);
    setCoverError(null);
    const seq = ++coverRequestSeqRef.current;
    void Promise.resolve()
      .then(() => onSetCover?.(fileId))
      .then(() => {
        if (coverRequestSeqRef.current !== seq) return;
        setCoverFileId(fileId);
        setConfirmation({ previousFileId });
        setCoverError(null);
        onSelectIndex(0);
      })
      .catch((err: unknown) => {
        if (coverRequestSeqRef.current !== seq) return;
        setConfirmation(null);
        setCoverError(err instanceof Error && err.message ? err.message : 'Could not change cover.');
      });
  };

  const undoCoverChange = () => {
    const previousFileId = confirmation?.previousFileId ?? null;
    setCoverError(null);
    const seq = ++coverRequestSeqRef.current;
    void Promise.resolve()
      .then(() => onSetCover?.(previousFileId))
      .then(() => {
        if (coverRequestSeqRef.current !== seq) return;
        setCoverFileId(previousFileId);
        setConfirmation(null);
        setCoverError(null);
        onSelectIndex(0);
      })
      .catch((err: unknown) => {
        if (coverRequestSeqRef.current !== seq) return;
        setCoverError(
          err instanceof Error && err.message ? err.message : 'Could not undo cover change.',
        );
      });
  };

  const content = (
    <div
      data-testid="shot-stack-popout"
      role="dialog"
      aria-modal="true"
      aria-label={`All images in ${stack.displayTitle}`}
      className="fixed inset-0 z-50 flex flex-col"
      style={{ backgroundColor: 'var(--surface-app)' }}
      onClick={(event) => {
        // Never let a click in here reach the card underneath and select/focus the shot.
        event.stopPropagation();
        handleShotStackBackdropClick(event, onClose);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div
        className="h-12 px-5 border-b flex items-center justify-between shrink-0 gap-4"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-baseline gap-3 min-w-0">
          <span className="font-editorial text-[19px] truncate">{stack.displayTitle}</span>
          <span
            data-testid="shot-stack-counter"
            className="text-[12px] tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatShotStackCounter(index, files.length)}
          </span>
        </div>
        <button
          {...buildShotStackCloseButtonProps(onClose)}
          data-testid="shot-stack-close"
          className="h-7 px-3 text-[12px] border cursor-pointer shrink-0"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
          }}
        >
          Close
        </button>
      </div>

      {coverError && (
        <div
          data-testid="shot-stack-cover-error"
          role="alert"
          className="h-8 px-5 border-b flex items-center gap-3 shrink-0 text-[12px]"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--alert-error)',
            color: 'var(--alert-error)',
          }}
        >
          <span>{coverError}</span>
        </div>
      )}

      {confirmation && (
        <div
          data-testid="shot-stack-cover-confirmation"
          className="h-8 px-5 border-b flex items-center gap-3 shrink-0 text-[12px]"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          <span>Cover changed</span>
          <button
            type="button"
            data-testid="shot-stack-undo-cover"
            onClick={undoCoverChange}
            className="underline cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            Undo cover change
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto p-4">
        <div
          className="grid gap-3 h-full"
          style={{
            gridTemplateColumns: `repeat(${Math.min(Math.max(files.length, 1), 3)}, minmax(0, 1fr))`,
            gridAutoRows: 'minmax(240px, 1fr)',
          }}
        >
          {files.map((file, fileIndex) => (
            <ShotStackTile
              key={file.fileId}
              file={file}
              cover={file.fileId === coverFileId}
              active={fileIndex === index}
              dragging={draggingFileId === file.fileId}
              coverSlotActive={fileIndex === 0 && coverSlotActive}
              onSelect={() => onSelectIndex(fileIndex)}
              onMakeCover={() => chooseCover(file.fileId)}
              onDragStart={() => setDraggingFileId(file.fileId)}
              onDragEnd={() => {
                setDraggingFileId(null);
                setCoverSlotActive(false);
              }}
              onDragOverCoverSlot={(event) => {
                if (draggingFileId) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setCoverSlotActive(true);
                }
              }}
              onDragLeaveCoverSlot={() => setCoverSlotActive(false)}
              onDropCoverSlot={(event) => {
                event.preventDefault();
                const droppedFileId =
                  event.dataTransfer.getData(SHOT_STACK_FILE_MIME) || draggingFileId;
                handleShotStackTileDrop(
                  0,
                  droppedFileId,
                  stack,
                  chooseCover,
                  coverFileId,
                );
                setCoverSlotActive(false);
                setDraggingFileId(null);
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
};
