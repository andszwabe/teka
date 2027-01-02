import React from 'react';
import type { PagePictureList } from '../../../shared/documents';
import type { Box } from '../../../shared/pdf-layout';
import { pictureCorners, type Matrix } from '../../../shared/pdf-pictures';

interface SourceHighlightProps {
  list: PagePictureList;
  drawn: { viewport: Matrix; width: number; height: number };
  zoom: number;
  pictures: ReadonlySet<number>;
  /** In points from the top left of the page as shown. */
  boxes: Box[];
}

/** Marks where a suggestion was read from. It takes no clicks. */
export default function SourceHighlight({
  list,
  drawn,
  zoom,
  pictures,
  boxes,
}: SourceHighlightProps): React.ReactElement | null {
  if (pictures.size === 0 && boxes.length === 0) return null;
  const marks = { fill: 'none', stroke: '#111', strokeWidth: 2 };
  const halo = { filter: 'drop-shadow(0 0 2px #fff) drop-shadow(0 0 2px #fff)' };
  return (
    <svg
      className="absolute left-0 top-0 pointer-events-none"
      width={drawn.width}
      height={drawn.height}
      aria-hidden="true"
      data-testid="pdf-source-highlight"
      style={halo}
    >
      {list.pictures
        .filter((p) => pictures.has(p.index))
        .map((p) => (
          <polygon
            key={p.index}
            data-testid="pdf-source-picture"
            points={pictureCorners(
              { order: p.order, objectId: null, matrix: p.matrix },
              drawn.viewport,
            )
              .map((corner) => corner.join(','))
              .join(' ')}
            {...marks}
          />
        ))}
      {boxes.map(([x0, y0, x1, y1], i) => (
        <rect
          key={i}
          data-testid="pdf-source-text"
          x={x0 * zoom - 2}
          y={y0 * zoom - 2}
          width={(x1 - x0) * zoom + 4}
          height={(y1 - y0) * zoom + 4}
          strokeDasharray="4 3"
          {...marks}
        />
      ))}
    </svg>
  );
}
