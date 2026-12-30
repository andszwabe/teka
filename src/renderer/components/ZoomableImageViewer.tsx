import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  isEditableFocusTarget,
  resolveActiveEditableElement,
  type EscapeDocumentLike,
} from '../lib/keyboard-focus';

export const MIN_ZOOM_SCALE = 1;
export const MAX_ZOOM_SCALE = 8;
export const VIEW_MAX_EDGE = 2400;
export const DEFAULT_TOGGLE_SCALE = 2;
export const ZOOM_STEP_FACTOR = 1.35;
export const ZOOM_FIT_SNAP_EPSILON = 0.01;

export interface Size2D {
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface ZoomState {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export const INITIAL_ZOOM_STATE: ZoomState = {
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

export type ZoomViewerKeyAction = 'in' | 'out' | 'reset';

export interface ZoomableImageViewerProps {
  fitSrc: string;
  viewSrc: string;
  alt: string;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  resetKey?: string;
  imageTestId?: string;
  testId?: string;
  className?: string;
  onPrevShot?: () => void;
  onNextShot?: () => void;
  prevShotDisabled?: boolean;
  nextShotDisabled?: boolean;
}

export function incomingPreviewUrl(
  rawFsPath: string,
  size: 'thumb' | 'large' | 'view' = 'thumb',
): string {
  const base = `thumb://incoming?path=${encodeURIComponent(rawFsPath)}`;
  if (size === 'large') return `${base}&size=large`;
  if (size === 'view') return `${base}&size=view`;
  return base;
}

export function isZoomedScale(scale: number): boolean {
  return scale > MIN_ZOOM_SCALE + ZOOM_FIT_SNAP_EPSILON;
}

export function resolveViewerImageSrc(fitSrc: string, viewSrc: string, scale: number): string {
  return isZoomedScale(scale) ? viewSrc : fitSrc;
}

export function computeFittedBox(viewport: Size2D, imageSize: Size2D | null): Size2D {
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { width: 0, height: 0 };
  }
  if (!imageSize || imageSize.width <= 0 || imageSize.height <= 0) {
    return { width: viewport.width, height: viewport.height };
  }
  const aspect = imageSize.width / imageSize.height;
  return {
    width: Math.min(viewport.width, viewport.height * aspect),
    height: Math.min(viewport.height, viewport.width / aspect),
  };
}

export function computeOneToOneScale(viewport: Size2D, naturalSize: Size2D | null): number {
  if (
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    !naturalSize ||
    naturalSize.width <= 0 ||
    naturalSize.height <= 0
  ) {
    return DEFAULT_TOGGLE_SCALE;
  }
  const longEdge = Math.max(naturalSize.width, naturalSize.height);
  const downscale = longEdge > VIEW_MAX_EDGE ? VIEW_MAX_EDGE / longEdge : 1;
  const viewW = naturalSize.width * downscale;
  const viewH = naturalSize.height * downscale;
  const fitRatio = Math.min(viewport.width / viewW, viewport.height / viewH);
  const rawScale = fitRatio > 0 ? 1 / fitRatio : DEFAULT_TOGGLE_SCALE;
  if (rawScale <= 1.15) {
    return DEFAULT_TOGGLE_SCALE;
  }
  return Math.max(1.15, Math.min(MAX_ZOOM_SCALE, rawScale));
}

export function clampPanOffset(
  offsetX: number,
  offsetY: number,
  scale: number,
  viewport: Size2D,
  imageSize: Size2D | null,
): { offsetX: number; offsetY: number } {
  if (!isZoomedScale(scale) || viewport.width <= 0 || viewport.height <= 0) {
    return { offsetX: 0, offsetY: 0 };
  }
  const fit = computeFittedBox(viewport, imageSize);
  const maxX = Math.max(0, (fit.width * scale - viewport.width) / 2);
  const maxY = Math.max(0, (fit.height * scale - viewport.height) / 2);
  return {
    offsetX: Math.max(-maxX, Math.min(maxX, offsetX)),
    offsetY: Math.max(-maxY, Math.min(maxY, offsetY)),
  };
}

export function zoomAboutPoint(
  state: ZoomState,
  targetScale: number,
  pointer: Point2D,
  viewport: Size2D,
  imageSize: Size2D | null,
): ZoomState {
  const nextScale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, targetScale));
  if (!isZoomedScale(nextScale)) {
    return INITIAL_ZOOM_STATE;
  }
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { scale: nextScale, offsetX: 0, offsetY: 0 };
  }
  const dx = pointer.x - viewport.width / 2;
  const dy = pointer.y - viewport.height / 2;
  const ratio = nextScale / state.scale;
  const rawX = dx - (dx - state.offsetX) * ratio;
  const rawY = dy - (dy - state.offsetY) * ratio;
  const clamped = clampPanOffset(rawX, rawY, nextScale, viewport, imageSize);
  return {
    scale: nextScale,
    ...clamped,
  };
}

export function applyPinchWheelZoom(
  state: ZoomState,
  input: {
    ctrlKey: boolean;
    deltaY: number;
    pointer: Point2D;
    viewport: Size2D;
    imageSize: Size2D | null;
  },
): ZoomState | null {
  if (!input.ctrlKey) return null;
  const clampedDelta = Math.max(-120, Math.min(120, input.deltaY));
  const factor = Math.exp(-clampedDelta * 0.006);
  return zoomAboutPoint(
    state,
    state.scale * factor,
    input.pointer,
    input.viewport,
    input.imageSize,
  );
}

export function toggleFitAndActualSize(
  state: ZoomState,
  pointer: Point2D,
  viewport: Size2D,
  naturalSize: Size2D | null,
): ZoomState {
  if (isZoomedScale(state.scale)) {
    return INITIAL_ZOOM_STATE;
  }
  const targetScale = computeOneToOneScale(viewport, naturalSize);
  return zoomAboutPoint(state, targetScale, pointer, viewport, naturalSize);
}

export function panByDelta(
  dragOrigin: { offsetX: number; offsetY: number },
  deltaX: number,
  deltaY: number,
  scale: number,
  viewport: Size2D,
  imageSize: Size2D | null,
): ZoomState {
  if (!isZoomedScale(scale)) {
    return INITIAL_ZOOM_STATE;
  }
  const clamped = clampPanOffset(
    dragOrigin.offsetX + deltaX,
    dragOrigin.offsetY + deltaY,
    scale,
    viewport,
    imageSize,
  );
  return {
    scale,
    ...clamped,
  };
}

export function isEditableViewerTarget(
  target: unknown,
  doc?: EscapeDocumentLike | null,
): boolean {
  if (isEditableFocusTarget(target)) return true;
  if (target && typeof target === 'object') {
    const candidate = target as { closest?: (selector: string) => unknown };
    if (
      typeof candidate.closest === 'function' &&
      candidate.closest('[contenteditable="true"], [contenteditable=""]')
    ) {
      return true;
    }
  }
  return Boolean(resolveActiveEditableElement(target, doc));
}

export function resolveZoomViewerKeyAction(
  event: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    target?: unknown;
  },
  scale: number,
  doc?: EscapeDocumentLike | null,
): ZoomViewerKeyAction | null {
  if (isEditableViewerTarget(event.target, doc)) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === 'Escape') {
    return isZoomedScale(scale) ? 'reset' : null;
  }
  if (event.key === '+' || event.key === '=') {
    return 'in';
  }
  if (event.key === '-' || event.key === '−') {
    return 'out';
  }
  if (event.key === '0' && !event.shiftKey) {
    return isZoomedScale(scale) ? 'reset' : null;
  }
  return null;
}

interface DragOrigin {
  pointerId: number;
  clientX: number;
  clientY: number;
  offsetX: number;
  offsetY: number;
}

function readContainerViewport(el: HTMLElement | null): Size2D {
  if (!el || typeof el.getBoundingClientRect !== 'function') {
    return { width: 0, height: 0 };
  }
  const rect = el.getBoundingClientRect();
  return {
    width: Number.isFinite(rect.width) ? rect.width : 0,
    height: Number.isFinite(rect.height) ? rect.height : 0,
  };
}

export const ZoomableImageViewer: React.FC<ZoomableImageViewerProps> = ({
  fitSrc,
  viewSrc,
  alt,
  naturalWidth,
  naturalHeight,
  resetKey,
  imageTestId,
  testId = 'zoomable-image-viewer',
  className = '',
  onPrevShot,
  onNextShot,
  prevShotDisabled = false,
  nextShotDisabled = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [zoomState, setZoomState] = useState<ZoomState>(INITIAL_ZOOM_STATE);
  const [measuredNaturalSize, setMeasuredNaturalSize] = useState<Size2D | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const dragRef = useRef<DragOrigin | null>(null);

  const propNaturalSize: Size2D | null =
    naturalWidth && naturalHeight && naturalWidth > 0 && naturalHeight > 0
      ? { width: naturalWidth, height: naturalHeight }
      : null;
  const imageSize = propNaturalSize ?? measuredNaturalSize;

  const zoomStateRef = useRef<ZoomState>(zoomState);
  zoomStateRef.current = zoomState;

  const imageSizeRef = useRef<Size2D | null>(imageSize);
  imageSizeRef.current = imageSize;

  const commitZoomState = useCallback((next: ZoomState) => {
    zoomStateRef.current = next;
    setZoomState(next);
  }, []);

  const effectiveResetKey = resetKey ?? fitSrc;
  useEffect(() => {
    dragRef.current = null;
    setDragging(false);
    setMeasuredNaturalSize(null);
    commitZoomState(INITIAL_ZOOM_STATE);
  }, [effectiveResetKey, commitZoomState]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const current = zoomStateRef.current;
      if (!isZoomedScale(current.scale)) return;
      const viewport = readContainerViewport(el);
      const clamped = clampPanOffset(
        current.offsetX,
        current.offsetY,
        current.scale,
        viewport,
        imageSizeRef.current,
      );
      if (clamped.offsetX !== current.offsetX || clamped.offsetY !== current.offsetY) {
        commitZoomState({ scale: current.scale, ...clamped });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [commitZoomState]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const rect =
        typeof el.getBoundingClientRect === 'function'
          ? el.getBoundingClientRect()
          : { left: 0, top: 0, width: 0, height: 0 };
      const viewport = {
        width: Number.isFinite(rect.width) ? rect.width : 0,
        height: Number.isFinite(rect.height) ? rect.height : 0,
      };
      const pointer = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      const next = applyPinchWheelZoom(zoomStateRef.current, {
        ctrlKey: true,
        deltaY: e.deltaY,
        pointer,
        viewport,
        imageSize: imageSizeRef.current,
      });
      if (next) {
        commitZoomState(next);
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [commitZoomState]);

  const stepZoom = useCallback(
    (factor: number) => {
      const viewport = readContainerViewport(containerRef.current);
      const center = { x: viewport.width / 2, y: viewport.height / 2 };
      const next = zoomAboutPoint(
        zoomStateRef.current,
        zoomStateRef.current.scale * factor,
        center,
        viewport,
        imageSizeRef.current,
      );
      commitZoomState(next);
    },
    [commitZoomState],
  );

  const toggleFit = useCallback(() => {
    const viewport = readContainerViewport(containerRef.current);
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    const next = toggleFitAndActualSize(
      zoomStateRef.current,
      center,
      viewport,
      imageSizeRef.current,
    );
    commitZoomState(next);
  }, [commitZoomState]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeDoc = typeof document !== 'undefined' ? document : null;
      const action = resolveZoomViewerKeyAction(e, zoomStateRef.current.scale, activeDoc);
      if (!action) return;
      if (action === 'reset') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        dragRef.current = null;
        setDragging(false);
        commitZoomState(INITIAL_ZOOM_STATE);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      stepZoom(action === 'in' ? ZOOM_STEP_FACTOR : 1 / ZOOM_STEP_FACTOR);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [commitZoomState, stepZoom]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!isZoomedScale(zoomStateRef.current.scale)) return;
    dragRef.current = {
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      offsetX: zoomStateRef.current.offsetX,
      offsetY: zoomStateRef.current.offsetY,
    };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const viewport = readContainerViewport(containerRef.current);
    const next = panByDelta(
      drag,
      e.clientX - drag.clientX,
      e.clientY - drag.clientY,
      zoomStateRef.current.scale,
      viewport,
      imageSizeRef.current,
    );
    commitZoomState(next);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    const rect =
      el && typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect()
        : { left: 0, top: 0, width: 0, height: 0 };
    const viewport = {
      width: Number.isFinite(rect.width) ? rect.width : 0,
      height: Number.isFinite(rect.height) ? rect.height : 0,
    };
    const pointer = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
    const next = toggleFitAndActualSize(
      zoomStateRef.current,
      pointer,
      viewport,
      imageSizeRef.current,
    );
    commitZoomState(next);
  };

  const isZoomed = isZoomedScale(zoomState.scale);
  const activeSrc = resolveViewerImageSrc(fitSrc, viewSrc, zoomState.scale);
  const cursorClass = dragging
    ? 'cursor-grabbing'
    : isZoomed
      ? 'cursor-grab'
      : 'cursor-zoom-in';
  const showShotArrows = Boolean(onPrevShot || onNextShot);
  const isPrevDisabled = prevShotDisabled || !onPrevShot;
  const isNextDisabled = nextShotDisabled || !onNextShot;
  const arrowButtonClass = (disabled: boolean) => {
    if (dragging) {
      return 'opacity-0 pointer-events-none cursor-default';
    }
    if (disabled) {
      return 'opacity-0 pointer-events-none group-hover:opacity-35 cursor-default';
    }
    return 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto cursor-pointer';
  };
  const handleShotArrowClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    handler: (() => void) | undefined,
    disabled: boolean,
  ) => {
    e.stopPropagation();
    if (disabled || !handler || dragging || dragRef.current) return;
    handler();
  };

  return (
    <div
      ref={containerRef}
      data-testid={testId}
      data-zoomed={isZoomed ? 'true' : 'false'}
      data-zoom-scale={zoomState.scale.toFixed(3)}
      data-hovered={hovered ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onDoubleClick={handleDoubleClick}
      className={`group relative w-full h-full overflow-hidden select-none flex items-center justify-center ${cursorClass} ${className}`}
    >
      <div
        data-testid="zoomable-image-stage"
        className="w-full h-full flex items-center justify-center"
        style={{
          transform: isZoomed
            ? `translate3d(${zoomState.offsetX}px, ${zoomState.offsetY}px, 0) scale(${zoomState.scale})`
            : 'none',
          transformOrigin: 'center center',
          willChange: isZoomed ? 'transform' : undefined,
        }}
      >
        <img
          data-testid={imageTestId}
          src={activeSrc}
          alt={alt}
          draggable={false}
          onLoad={(e) => {
            const nw = e.currentTarget.naturalWidth;
            const nh = e.currentTarget.naturalHeight;
            if (nw > 0 && nh > 0) {
              setMeasuredNaturalSize({ width: nw, height: nh });
            }
          }}
          className="w-full h-full object-contain pointer-events-none select-none"
        />
      </div>

      {showShotArrows && (
        <>
          <button
            type="button"
            data-testid="viewer-prev-shot"
            aria-label="Previous shot"
            data-visible={hovered && !dragging ? 'true' : 'false'}
            disabled={isPrevDisabled}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => handleShotArrowClick(e, onPrevShot, isPrevDisabled)}
            className={`absolute left-3 top-1/2 -translate-y-1/2 z-10 h-9 w-9 flex items-center justify-center rounded-full border-0 text-[18px] leading-none transition-all hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${arrowButtonClass(isPrevDisabled)}`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              color: 'var(--text-primary)',
              boxShadow: 'var(--thumb-shadow)',
            }}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <button
            type="button"
            data-testid="viewer-next-shot"
            aria-label="Next shot"
            data-visible={hovered && !dragging ? 'true' : 'false'}
            disabled={isNextDisabled}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => handleShotArrowClick(e, onNextShot, isNextDisabled)}
            className={`absolute right-3 top-1/2 -translate-y-1/2 z-10 h-9 w-9 flex items-center justify-center rounded-full border-0 text-[18px] leading-none transition-all hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${arrowButtonClass(isNextDisabled)}`}
            style={{
              backgroundColor: 'var(--surface-panel)',
              color: 'var(--text-primary)',
              boxShadow: 'var(--thumb-shadow)',
            }}
          >
            <span aria-hidden="true">›</span>
          </button>
        </>
      )}

      <div
        data-testid="zoom-controls"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-[6px] border-0 px-0.5 py-0.5 text-[11px] tabular-nums"
        style={{
          backgroundColor: 'var(--surface-panel)',
          color: 'var(--text-primary)',
          boxShadow: 'var(--thumb-shadow)',
        }}
      >
        <button
          type="button"
          data-testid="zoom-out"
          aria-label="Zoom out"
          disabled={!isZoomed}
          onClick={() => stepZoom(1 / ZOOM_STEP_FACTOR)}
          className="h-6 w-6 flex items-center justify-center border-0 rounded-[4px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
        >
          −
        </button>
        <button
          type="button"
          data-testid="zoom-fit-toggle"
          aria-label={isZoomed ? 'Fit to frame' : 'Zoom to 100%'}
          onClick={toggleFit}
          className="h-6 px-2 flex items-center justify-center border-0 rounded-[4px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
        >
          {isZoomed ? 'Fit' : '100%'}
        </button>
        <button
          type="button"
          data-testid="zoom-in"
          aria-label="Zoom in"
          disabled={zoomState.scale >= MAX_ZOOM_SCALE}
          onClick={() => stepZoom(ZOOM_STEP_FACTOR)}
          className="h-6 w-6 flex items-center justify-center border-0 rounded-[4px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
        >
          +
        </button>
      </div>
    </div>
  );
};
