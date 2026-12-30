import React from 'react';
import type { LayoutChoice } from './model';

/** Where the text and photos go, as fractions of the page: left, top, width, height. */
type Box = readonly [number, number, number, number];

const SKETCHES: Record<string, { photos: Box[]; text: Box[] }> = {
  'photo-right': { photos: [[50, 10, 42, 80]], text: [[8, 20, 34, 6], [8, 32, 34, 30]] },
  'text-only': { photos: [], text: [[8, 14, 40, 6], [8, 28, 84, 56]] },
  intro: { photos: [[55, 0, 45, 100]], text: [[8, 30, 38, 10], [8, 48, 38, 24]] },
  'photo-only': { photos: [[15, 8, 70, 84]], text: [] },
  'equal-height': { photos: [[8, 10, 40, 66], [52, 10, 40, 66]], text: [[8, 84, 40, 6], [52, 84, 40, 6]] },
  'text-below': { photos: [[8, 8, 84, 66]], text: [[8, 82, 50, 8]] },
  'text-left': { photos: [[40, 10, 52, 80]], text: [[8, 30, 24, 40]] },
  'full-bleed': { photos: [[0, 0, 100, 100]], text: [] },
};

const Sketch: React.FC<{ variant: string }> = ({ variant }) => {
  const sketch = SKETCHES[variant] ?? SKETCHES['photo-only'];
  const boxes = [
    ...sketch.photos.map((box) => [box, 0.55] as const),
    ...sketch.text.map((box) => [box, 0.2] as const),
  ];
  return (
    <span
      aria-hidden="true"
      className="relative block w-full bg-[var(--state-hover)] border border-[var(--border-hairline)]"
      style={{ aspectRatio: '16 / 9' }}
    >
      {boxes.map(([[left, top, width, height], opacity], n) => (
        <span
          key={n}
          className="absolute"
          style={{
            left: `${left}%`,
            top: `${top}%`,
            width: `${width}%`,
            height: `${height}%`,
            opacity,
            backgroundColor: 'currentColor',
          }}
        />
      ))}
    </span>
  );
};

interface Props {
  choices: LayoutChoice[];
  /** The layout and style the page is drawn with now. */
  current: { layoutId: string; variant: string };
  /** True when this slide has its own choice. */
  own: boolean;
  readOnly: boolean;
  onChoose: (choice: LayoutChoice | null) => void;
}

export const LayoutPicker: React.FC<Props> = ({ choices, current, own, readOnly, onChoose }) => (
  <div role="group" aria-label="Layout" className="flex flex-col gap-1">
    <div className="flex items-baseline justify-between gap-2">
      <span style={{ color: 'var(--text-secondary)' }}>Layout</span>
      {own ? (
        <button
          type="button"
          data-testid="portfolio-slide-reset-layout"
          aria-label="Reset layout"
          className="text-[11px] underline-offset-2 hover:underline"
          disabled={readOnly}
          onClick={() => onChoose(null)}
        >
          • Reset
        </button>
      ) : (
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Automatic
        </span>
      )}
    </div>
    <div className="grid grid-cols-2 gap-1">
      {choices.map((choice) => {
        const selected = choice.layoutId === current.layoutId && choice.variant === current.variant;
        const isDisabled = readOnly || choice.reason !== null;
        return (
          <button
            key={`${choice.layoutId}/${choice.variant}`}
            type="button"
            data-testid={`portfolio-layout-${choice.layoutId}-${choice.variant}`}
            aria-pressed={selected}
            disabled={isDisabled}
            title={choice.reason ?? (readOnly ? 'Opened read-only (newer TEKA version)' : undefined)}
            onClick={() => onChoose(choice)}
            className={`flex flex-col gap-1 p-1 rounded-[5px] text-left text-[11px] disabled:cursor-not-allowed ${selected ? 'bg-[var(--state-selected)]' : 'enabled:hover:bg-[var(--state-hover)]'}`}
          >
            <span className={isDisabled ? 'opacity-45' : undefined}>
              <Sketch variant={choice.variant} />
            </span>
            <span
              className="min-w-0 break-words leading-snug"
              style={isDisabled ? { color: 'var(--text-secondary)' } : undefined}
            >
              {choice.label}
            </span>
            {choice.reason && (
              <span
                className="text-[10px] leading-tight min-w-0 break-words"
                style={{ color: 'var(--text-muted)' }}
              >
                {choice.reason}
              </span>
            )}
          </button>
        );
      })}
    </div>
  </div>
);
