import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PortfolioDeckSlide } from '../../../shared/ipc';
import { deckImageSrc, slideWorkId } from './model';

export const SLIDE_STRIP_VIRTUALIZE_THRESHOLD = 24;
export const SLIDE_STRIP_ROW_HEIGHT = 124;
export const SLIDE_STRIP_OVERSCAN = 5;
export const SLIDE_STRIP_DEFAULT_VIEWPORT = 620;

export interface SlideWindow {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
  virtualized: boolean;
}

/** Computes the visible slide slice and spacer padding for large decks. */
export function computeSlideWindow(input: {
  total: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
  overscan?: number;
  threshold?: number;
}): SlideWindow {
  const rowHeight = input.rowHeight ?? SLIDE_STRIP_ROW_HEIGHT;
  const overscan = input.overscan ?? SLIDE_STRIP_OVERSCAN;
  const threshold = input.threshold ?? SLIDE_STRIP_VIRTUALIZE_THRESHOLD;
  if (input.total <= threshold) {
    return { start: 0, end: input.total, padTop: 0, padBottom: 0, virtualized: false };
  }
  const safeViewport = input.viewportHeight > 0 ? input.viewportHeight : SLIDE_STRIP_DEFAULT_VIEWPORT;
  const safeScroll = Math.max(0, input.scrollTop);
  const firstVisible = Math.floor(safeScroll / rowHeight);
  const visibleCount = Math.max(1, Math.ceil(safeViewport / rowHeight));
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(input.total, firstVisible + visibleCount + overscan);
  return {
    start,
    end,
    padTop: start * rowHeight,
    padBottom: Math.max(0, (input.total - end) * rowHeight),
    virtualized: true,
  };
}

/** Computes a clamped scrollTop that brings `index` into view inside the strip viewport. */
export function scrollTopForIndex(input: {
  index: number;
  total: number;
  currentScrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
}): number {
  const rowHeight = input.rowHeight ?? SLIDE_STRIP_ROW_HEIGHT;
  const safeViewport = input.viewportHeight > 0 ? input.viewportHeight : SLIDE_STRIP_DEFAULT_VIEWPORT;
  const maxScroll = Math.max(0, input.total * rowHeight - safeViewport);
  const itemTop = Math.max(0, input.index) * rowHeight;
  const itemBottom = itemTop + rowHeight;
  const current = Math.max(0, Math.min(maxScroll, input.currentScrollTop));
  if (itemTop < current) {
    return Math.max(0, Math.min(maxScroll, itemTop));
  }
  if (itemBottom > current + safeViewport) {
    return Math.max(0, Math.min(maxScroll, itemBottom - safeViewport));
  }
  return current;
}

const SlideThumbImg: React.FC<{ src: string }> = React.memo(({ src }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <span
        aria-hidden="true"
        data-testid="portfolio-strip-img-fallback"
        className="block w-full h-full opacity-15"
        style={{ backgroundColor: 'currentColor' }}
      />
    );
  }

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className="min-w-0 h-full object-contain"
    />
  );
});

interface SlideStripItemProps {
  slide: PortfolioDeckSlide;
  index: number;
  total: number;
  selected: boolean;
  tabbable: boolean;
  workId: string | null;
  readOnly: boolean;
  onSelect: (slideId: string) => void;
  onNavigate: (nextIndex: number) => void;
  registerButton: (slideId: string, el: HTMLButtonElement | null) => void;
  onDragStartWork: (workId: string | null) => void;
  onDropOnWork: (workId: string | null) => void;
}

const SlideStripItem: React.FC<SlideStripItemProps> = React.memo(
  ({
    slide,
    index,
    total,
    selected,
    tabbable,
    workId,
    readOnly,
    onSelect,
    onNavigate,
    registerButton,
    onDragStartWork,
    onDropOnWork,
  }) => {
    const title = slide.text.title || slide.images[0]?.title || '';
    const refCallback = useCallback(
      (el: HTMLButtonElement | null) => registerButton(slide.id, el),
      [registerButton, slide.id],
    );

    return (
      <li
        aria-posinset={index + 1}
        aria-setsize={total}
        draggable={!readOnly && workId !== null}
        onDragStart={(e) => {
          onDragStartWork(workId);
          e.dataTransfer?.setData('text/plain', workId ?? '');
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDropOnWork(workId);
        }}
      >
        <button
          ref={refCallback}
          type="button"
          data-testid={`portfolio-slide-${index + 1}`}
          data-slide={slide.id}
          aria-label={`Slide ${index + 1} of ${total}${title ? `, ${title}` : ''}`}
          aria-current={selected ? 'true' : undefined}
          tabIndex={tabbable ? 0 : -1}
          className={`teka-portfolio-slide-btn w-full flex items-start gap-2 p-1 rounded-[5px] text-left ${selected ? 'bg-[var(--state-selected)]' : 'hover:bg-[var(--state-hover)]'}`}
          onClick={() => onSelect(slide.id)}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            let next: number | null = null;
            if (e.key === 'ArrowUp') next = index - 1;
            else if (e.key === 'ArrowDown') next = index + 1;
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = total - 1;
            else if (e.key === 'PageUp') next = Math.max(0, index - 10);
            else if (e.key === 'PageDown') next = Math.min(total - 1, index + 10);
            if (next === null || next < 0 || next >= total || next === index) return;
            e.preventDefault();
            onNavigate(next);
          }}
        >
          <span
            className="w-5 shrink-0 text-[11px] tabular-nums text-right"
            style={{ color: selected ? 'var(--text-primary)' : 'var(--text-muted)' }}
          >
            {index + 1}
          </span>
          <span
            className={`flex-1 min-w-0 flex flex-col justify-between gap-1 p-1.5 overflow-hidden border ${selected ? 'teka-portfolio-slide-frame-selected' : 'border-[var(--border-hairline)]'}`}
            style={{
              aspectRatio: slide.theme.format === '16:9' ? '16 / 9' : '297 / 210',
              backgroundColor: slide.theme.background,
              color: slide.theme.foreground,
            }}
          >
            <span className="flex-1 min-h-0 flex items-center justify-center gap-1">
              {slide.images.map((image, n) => (
                <SlideThumbImg key={`${image.shotId}-${n}`} src={deckImageSrc(image.src)} />
              ))}
            </span>
            <span className="text-[9px] truncate">{title}</span>
          </span>
        </button>
      </li>
    );
  },
);

interface Props {
  slides: PortfolioDeckSlide[];
  selectedId: string | null;
  workIds: ReadonlySet<string>;
  readOnly: boolean;
  onSelect: (slideId: string) => void;
  onMoveWork: (workId: string, targetWorkId: string) => void;
  emptyReady?: boolean;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
}

/** A small sketch of each page: its background, photos and title. */
export const SlideStrip: React.FC<Props> = React.memo(
  ({
    slides,
    selectedId,
    workIds,
    readOnly,
    onSelect,
    onMoveWork,
    emptyReady = false,
    scrollContainerRef,
  }) => {
    const draggedRef = useRef<string | null>(null);
    const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
    const pendingFocusIdRef = useRef<string | null>(null);

    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(SLIDE_STRIP_DEFAULT_VIEWPORT);

    const selectedIndex = slides.findIndex((s) => s.id === selectedId);
    const [prevSelectedId, setPrevSelectedId] = useState(selectedId);

    // Ensure a newly selected slide is immediately inside the rendered window on the same render.
    let effectiveScrollTop = scrollTop;
    if (selectedId !== prevSelectedId) {
      setPrevSelectedId(selectedId);
      if (selectedIndex >= 0 && slides.length > SLIDE_STRIP_VIRTUALIZE_THRESHOLD) {
        const nextScroll = scrollTopForIndex({
          index: selectedIndex,
          total: slides.length,
          currentScrollTop: scrollTop,
          viewportHeight,
        });
        if (nextScroll !== scrollTop) {
          effectiveScrollTop = nextScroll;
          setScrollTop(nextScroll);
        }
      }
    }

    const win = computeSlideWindow({
      total: slides.length,
      scrollTop: effectiveScrollTop,
      viewportHeight,
    });

    const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
    const tabbableIndex =
      activeIndex >= win.start && activeIndex < win.end ? activeIndex : win.start;

    useEffect(() => {
      const container = scrollContainerRef?.current;
      if (!container) return undefined;
      if (container.clientHeight > 0) {
        setViewportHeight(container.clientHeight);
      }
      const onScroll = () => setScrollTop(container.scrollTop);
      container.addEventListener('scroll', onScroll, { passive: true });
      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(([entry]) => {
          if (entry.contentRect.height > 0) {
            setViewportHeight(entry.contentRect.height);
          }
        });
        observer.observe(container);
      }
      return () => {
        container.removeEventListener('scroll', onScroll);
        observer?.disconnect();
      };
    }, [scrollContainerRef]);

    // Sync real DOM scrollTop when selection jumps outside the current window.
    useEffect(() => {
      const container = scrollContainerRef?.current;
      if (!container || !win.virtualized) return;
      if (Math.abs(container.scrollTop - scrollTop) > 1) {
        container.scrollTop = scrollTop;
      }
    }, [scrollContainerRef, scrollTop, win.virtualized]);

    // Move focus to the navigated slide button once it is mounted in the window.
    useEffect(() => {
      const targetId = pendingFocusIdRef.current;
      if (!targetId || targetId !== selectedId) return;
      const btn = buttonRefs.current.get(targetId);
      if (!btn) return;
      pendingFocusIdRef.current = null;
      btn.focus();
      btn.scrollIntoView?.({ block: 'nearest' });
    }, [selectedId, win.start, win.end]);

    const registerButton = useCallback((slideId: string, el: HTMLButtonElement | null) => {
      if (el) buttonRefs.current.set(slideId, el);
      else buttonRefs.current.delete(slideId);
    }, []);

    const onNavigate = useCallback(
      (nextIndex: number) => {
        const target = slides[nextIndex];
        if (!target) return;
        pendingFocusIdRef.current = target.id;
        onSelect(target.id);
      },
      [slides, onSelect],
    );

    const onDragStartWork = useCallback((workId: string | null) => {
      draggedRef.current = workId;
    }, []);

    const onDropOnWork = useCallback(
      (workId: string | null) => {
        const dragged = draggedRef.current;
        draggedRef.current = null;
        if (!readOnly && dragged && workId && dragged !== workId) {
          onMoveWork(dragged, workId);
        }
      },
      [readOnly, onMoveWork],
    );

    if (slides.length === 0) {
      return emptyReady ? (
        <p
          data-testid="portfolio-strip-empty"
          className="px-1 py-2 text-[11px]"
          style={{ color: 'var(--text-muted)' }}
        >
          No slides yet.
        </p>
      ) : null;
    }

    const visibleSlides = slides.slice(win.start, win.end);

    return (
      <ol
        aria-label="Slides"
        data-testid="portfolio-strip"
        className="flex flex-col gap-2"
        style={win.virtualized ? { paddingTop: win.padTop, paddingBottom: win.padBottom } : undefined}
      >
        {visibleSlides.map((slide, offset) => {
          const index = win.start + offset;
          return (
            <SlideStripItem
              key={slide.id}
              slide={slide}
              index={index}
              total={slides.length}
              selected={slide.id === selectedId}
              tabbable={index === tabbableIndex}
              workId={slideWorkId(slide, workIds)}
              readOnly={readOnly}
              onSelect={onSelect}
              onNavigate={onNavigate}
              registerButton={registerButton}
              onDragStartWork={onDragStartWork}
              onDropOnWork={onDropOnWork}
            />
          );
        })}
      </ol>
    );
  },
);
