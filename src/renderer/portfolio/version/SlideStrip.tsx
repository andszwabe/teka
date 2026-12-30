import React, { useRef } from 'react';
import type { PortfolioDeckSlide } from '../../../shared/ipc';
import { deckImageSrc, slideWorkId } from './model';

interface Props {
  slides: PortfolioDeckSlide[];
  selectedId: string | null;
  workIds: ReadonlySet<string>;
  readOnly: boolean;
  onSelect: (slideId: string) => void;
  onMoveWork: (workId: string, targetWorkId: string) => void;
}

/** A small sketch of each page: its background, photos and title. */
export const SlideStrip: React.FC<Props> = ({
  slides,
  selectedId,
  workIds,
  readOnly,
  onSelect,
  onMoveWork,
}) => {
  const draggedRef = useRef<string | null>(null);

  return (
    <ol aria-label="Slides" data-testid="portfolio-strip" className="flex flex-col gap-2">
      {slides.map((slide, index) => {
        const workId = slideWorkId(slide, workIds);
        const title = slide.text.title || slide.images[0]?.title || '';
        const selected = slide.id === selectedId;
        return (
          <li
            key={slide.id}
            draggable={!readOnly && workId !== null}
            onDragStart={(e) => {
              draggedRef.current = workId;
              e.dataTransfer?.setData('text/plain', workId ?? '');
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const dragged = draggedRef.current;
              draggedRef.current = null;
              if (!readOnly && dragged && workId && dragged !== workId) onMoveWork(dragged, workId);
            }}
          >
            <button
              type="button"
              data-testid={`portfolio-slide-${index + 1}`}
              data-slide={slide.id}
              aria-label={`Slide ${index + 1}${title ? `, ${title}` : ''}`}
              aria-current={selected ? 'true' : undefined}
              className={`w-full flex items-start gap-2 p-1 rounded-[5px] text-left ${selected ? 'bg-[var(--state-selected)]' : 'hover:bg-[var(--state-hover)]'}`}
              onClick={() => onSelect(slide.id)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                e.preventDefault();
                const next = index + (e.key === 'ArrowUp' ? -1 : 1);
                if (!slides[next]) return;
                onSelect(slides[next].id);
                const buttons = (e.currentTarget as HTMLElement)
                  .closest('ol')
                  ?.querySelectorAll<HTMLElement>('button');
                buttons?.[next]?.focus();
              }}
            >
              <span className="w-5 shrink-0 text-[11px] tabular-nums text-right" style={{ color: 'var(--text-muted)' }}>
                {index + 1}
              </span>
              <span
                className="flex-1 min-w-0 flex flex-col justify-between gap-1 p-1.5 overflow-hidden border border-[var(--border-hairline)]"
                style={{
                  aspectRatio: slide.theme.format === '16:9' ? '16 / 9' : '297 / 210',
                  backgroundColor: slide.theme.background,
                  color: slide.theme.foreground,
                }}
              >
                <span className="flex-1 min-h-0 flex items-center justify-center gap-1">
                  {slide.images.map((image, n) => (
                    <img
                      key={`${image.shotId}-${n}`}
                      src={deckImageSrc(image.src)}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      className="min-w-0 h-full object-contain"
                    />
                  ))}
                </span>
                <span className="text-[9px] truncate">{title}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
};
