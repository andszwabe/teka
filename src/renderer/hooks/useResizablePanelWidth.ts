import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

export const DEFAULT_MAX_VIEWPORT_RATIO = 0.45;
export const DEFAULT_FALLBACK_VIEWPORT_WIDTH = 1440;
export const KEYBOARD_RESIZE_STEP = 16;
export const KEYBOARD_RESIZE_LARGE_STEP = 48;

export function computeMaxPanelWidth(
  viewportWidth: number,
  minWidth: number,
  maxViewportRatio = DEFAULT_MAX_VIEWPORT_RATIO,
): number {
  const safeViewport =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : DEFAULT_FALLBACK_VIEWPORT_WIDTH;
  return Math.max(minWidth, Math.floor(safeViewport * maxViewportRatio));
}

export function clampPanelWidth(width: number, minWidth: number, maxWidth: number): number {
  const upper = Math.max(minWidth, maxWidth);
  if (!Number.isFinite(width)) return minWidth;
  return Math.round(Math.max(minWidth, Math.min(upper, width)));
}

export interface UseResizablePanelWidthOptions {
  defaultWidth: number;
  minWidth: number;
  maxViewportRatio?: number;
  ariaLabel: string;
}

export interface ResizablePanelHandleProps {
  role: 'separator';
  tabIndex: 0;
  'aria-orientation': 'vertical';
  'aria-label': string;
  'aria-valuenow': number;
  'aria-valuemin': number;
  'aria-valuemax': number;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLElement>) => void;
  onDoubleClick: (e: React.MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}

export interface UseResizablePanelWidthResult {
  width: number;
  minWidth: number;
  maxWidth: number;
  isDragging: boolean;
  reset: () => void;
  handleProps: ResizablePanelHandleProps;
}

interface DragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  target: HTMLElement | null;
}

function readViewportWidth(defaultWidth: number, maxViewportRatio: number): number {
  if (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0) {
    return window.innerWidth;
  }
  return Math.max(
    DEFAULT_FALLBACK_VIEWPORT_WIDTH,
    Math.ceil(defaultWidth / maxViewportRatio),
  );
}

/**
 * Session-scoped pointer-drag & keyboard width state for a left vertical rail.
 * Clamped to `[minWidth, floor(viewportWidth * maxViewportRatio)]`; double-click resets.
 */
export function useResizablePanelWidth(
  options: UseResizablePanelWidthOptions,
): UseResizablePanelWidthResult {
  const {
    defaultWidth,
    minWidth,
    maxViewportRatio = DEFAULT_MAX_VIEWPORT_RATIO,
    ariaLabel,
  } = options;

  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readViewportWidth(defaultWidth, maxViewportRatio),
  );
  const [rawWidth, setRawWidth] = useState<number>(defaultWidth);
  const [isDragging, setIsDragging] = useState(false);

  const maxWidth = computeMaxPanelWidth(viewportWidth, minWidth, maxViewportRatio);
  const width = clampPanelWidth(rawWidth, minWidth, maxWidth);

  const widthRef = useRef(width);
  widthRef.current = width;

  const boundsRef = useRef({ minWidth, maxWidth, defaultWidth });
  boundsRef.current = { minWidth, maxWidth, defaultWidth };

  const dragRef = useRef<DragState | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const syncViewport = () => {
      setViewportWidth(readViewportWidth(defaultWidth, maxViewportRatio));
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, [defaultWidth, maxViewportRatio]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const reset = useCallback(() => {
    const { minWidth: min, maxWidth: max, defaultWidth: def } = boundsRef.current;
    setRawWidth(clampPanelWidth(def, min, max));
  }, []);

  const updateFromClientX = useCallback((clientX: number, drag: DragState) => {
    const { minWidth: min, maxWidth: max } = boundsRef.current;
    setRawWidth(clampPanelWidth(drag.startWidth + (clientX - drag.startX), min, max));
  }, []);

  const finishDrag = useCallback((pointerId: number, target?: HTMLElement | null) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    cleanupDragRef.current?.();
    cleanupDragRef.current = null;
    const el = target ?? drag.target;
    if (el) {
      try {
        if (el.hasPointerCapture?.(pointerId)) {
          el.releasePointerCapture?.(pointerId);
        }
      } catch {
        // Ignore when pointer capture was not active or already released.
      }
    }
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;

      const target = e.currentTarget;
      const pointerId = e.pointerId ?? 0;
      const drag: DragState = {
        pointerId,
        startX: e.clientX,
        startWidth: widthRef.current,
        target,
      };
      dragRef.current = drag;
      setIsDragging(true);

      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        // Ignore in synthetic DOM environments without pointer capture support.
      }

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        const onWindowMove = (ev: PointerEvent) => {
          const active = dragRef.current;
          if (!active || (ev.pointerId ?? 0) !== active.pointerId) return;
          updateFromClientX(ev.clientX, active);
        };
        const onWindowEnd = (ev: PointerEvent) => {
          finishDrag(ev.pointerId ?? 0);
        };
        window.addEventListener('pointermove', onWindowMove);
        window.addEventListener('pointerup', onWindowEnd);
        window.addEventListener('pointercancel', onWindowEnd);
        cleanupDragRef.current = () => {
          window.removeEventListener('pointermove', onWindowMove);
          window.removeEventListener('pointerup', onWindowEnd);
          window.removeEventListener('pointercancel', onWindowEnd);
        };
      }
    },
    [finishDrag, updateFromClientX],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || (e.pointerId ?? 0) !== drag.pointerId) return;
      updateFromClientX(e.clientX, drag);
    },
    [updateFromClientX],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      finishDrag(e.pointerId ?? 0, e.currentTarget);
    },
    [finishDrag],
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      finishDrag(e.pointerId ?? 0, e.currentTarget);
    },
    [finishDrag],
  );

  const onDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      reset();
    },
    [reset],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const { minWidth: min, maxWidth: max } = boundsRef.current;
      const step = e.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault();
          e.stopPropagation();
          setRawWidth(clampPanelWidth(widthRef.current + step, min, max));
          break;
        case 'ArrowLeft':
          e.preventDefault();
          e.stopPropagation();
          setRawWidth(clampPanelWidth(widthRef.current - step, min, max));
          break;
        case 'Home':
          e.preventDefault();
          e.stopPropagation();
          setRawWidth(min);
          break;
        case 'End':
          e.preventDefault();
          e.stopPropagation();
          setRawWidth(max);
          break;
        case 'Enter':
          e.preventDefault();
          e.stopPropagation();
          reset();
          break;
      }
    },
    [reset],
  );

  return {
    width,
    minWidth,
    maxWidth,
    isDragging,
    reset,
    handleProps: {
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'vertical',
      'aria-label': ariaLabel,
      'aria-valuenow': width,
      'aria-valuemin': minWidth,
      'aria-valuemax': maxWidth,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onDoubleClick,
      onKeyDown,
    },
  };
}
