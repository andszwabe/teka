import React, { useState } from 'react';
import type { PagePictureList, PickablePicture } from '../../../shared/documents';
import {
  pictureCorners,
  pictureLabel,
  picturesAt,
  type Matrix,
} from '../../../shared/pdf-pictures';

interface PictureOverlayProps {
  list: PagePictureList;
  /** PDF.js's transform for the page as drawn: zoom and page rotation included. */
  viewport: Matrix;
  width: number;
  height: number;
  selected: ReadonlySet<number>;
  onToggle: (index: number) => void;
}

const LIST_WIDTH = 200;

const asPagePicture = (p: PickablePicture) => ({ order: p.order, objectId: null, matrix: p.matrix });

/** Click targets over a drawn PDF page. Each picture is also a button in the list for the keyboard. */
export default function PictureOverlay({
  list,
  viewport,
  width,
  height,
  selected,
  onToggle,
}: PictureOverlayProps): React.ReactElement {
  const [under, setUnder] = useState<number[]>([]);
  /** Where the last click was, so the list opens in view however far the page is scrolled. */
  const [spot, setSpot] = useState({ left: 0, top: 0 });

  const click = (e: React.MouseEvent<SVGSVGElement>): void => {
    // Measured from the overlay itself, so scrolling needs nothing extra.
    const box = e.currentTarget.getBoundingClientRect();
    const at: [number, number] = [e.clientX - box.left, e.clientY - box.top];
    const hits = picturesAt(list.pictures.map(asPagePicture), viewport, at).map(
      (hit) => list.pictures.find((p) => p.order === hit.order)!.index,
    );
    // Kept clear of the right edge of the page, where it would be cut off.
    setSpot({ left: Math.max(0, Math.min(at[0], width - LIST_WIDTH)), top: at[1] });
    setUnder(hits.length > 1 ? hits : []);
    if (hits.length > 0) onToggle(hits[0]);
  };

  return (
    <>
      <svg
        className="absolute left-0 top-0 cursor-pointer"
        width={width}
        height={height}
        data-testid="pdf-picture-overlay"
        aria-hidden="true"
        onClick={click}
      >
        {list.pictures.map((picture) => (
          <polygon
            key={picture.index}
            data-testid="pdf-picture"
            data-selected={selected.has(picture.index)}
            points={pictureCorners(asPagePicture(picture), viewport)
              .map((corner) => corner.join(','))
              .join(' ')}
            fill={selected.has(picture.index) ? 'rgba(20,20,20,0.25)' : 'transparent'}
            stroke={selected.has(picture.index) ? '#fff' : 'rgba(128,128,128,0.6)'}
            strokeWidth={selected.has(picture.index) ? 3 : 1}
            style={
              selected.has(picture.index)
                ? { filter: 'drop-shadow(0 0 2px #000) drop-shadow(0 0 2px #000)' }
                : undefined
            }
          />
        ))}
      </svg>
      {under.length > 1 && (
        <div
          role="group"
          aria-label="Pictures at this spot"
          data-testid="pdf-pictures-under"
          style={{ ...spot, width: LIST_WIDTH }}
          className="absolute flex flex-col gap-1 p-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[12px] text-[var(--text-primary)]"
        >
          <span>Pictures at this spot, top first</span>
          {under.map((index) => (
            <label key={index} className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={selected.has(index)} onChange={() => onToggle(index)} />
              {pictureLabel(index)}
            </label>
          ))}
          <button type="button" className="cursor-pointer" onClick={() => setUnder([])}>
            Done
          </button>
        </div>
      )}
    </>
  );
}
