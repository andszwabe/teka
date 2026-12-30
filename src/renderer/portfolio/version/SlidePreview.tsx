import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PortfolioPageFormat } from '../../../shared/ipc';
import { singleSlideDocument } from './model';

/** Page sizes of the engine's document, in CSS pixels. */
const PAGE: Record<PortfolioPageFormat, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  'a4-landscape': { width: 1122, height: 793 },
};

interface Props {
  html: string;
  slideId: string;
  format: PortfolioPageFormat;
  label: string;
}

/** One page of the engine's document, scaled to the space there is. Nothing in it can run or be clicked. */
export const SlidePreview: React.FC<Props> = ({ html, slideId, format, label }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const page = PAGE[format];
  const scale = width / page.width;
  const document = useMemo(() => singleSlideDocument(html, slideId), [html, slideId]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={boxRef} className="w-full">
      <div className="overflow-hidden" style={{ width, height: page.height * scale }}>
        <iframe
          data-testid="portfolio-preview-frame"
          title={label}
          sandbox=""
          tabIndex={-1}
          srcDoc={document}
          style={{
            width: page.width,
            height: page.height,
            border: 0,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
};
