import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PortfolioPageFormat } from '../../../shared/ipc';
import { extractSingleSlideDocument, indexDeckHtml } from './model';

/** Page sizes of the engine's document, in CSS pixels. */
const PAGE: Record<PortfolioPageFormat, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  'a4-landscape': { width: 1122, height: 793 },
};

/** Fits a portfolio page inside the available preview box while preserving its exact aspect ratio. */
export function fitPreviewBox(
  availWidth: number,
  availHeight: number,
  format: PortfolioPageFormat,
): { width: number; height: number; scale: number } {
  const page = PAGE[format];
  const safeWidth = availWidth > 0 ? availWidth : 640;
  const scaleW = safeWidth / page.width;
  const scale = availHeight > 0 ? Math.min(scaleW, availHeight / page.height) : scaleW;
  return {
    width: Math.floor(page.width * scale),
    height: Math.floor(page.height * scale),
    scale,
  };
}

interface Props {
  html: string;
  slideId: string;
  format: PortfolioPageFormat;
  label: string;
}

/** One page of the engine's document, scaled to the space there is. Nothing in it can run or be clicked. */
export const SlidePreview: React.FC<Props> = React.memo(({ html, slideId, format, label }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState<{ width: number; height: number }>({ width: 640, height: 0 });
  const page = PAGE[format];
  const box = fitPreviewBox(avail.width, avail.height, format);
  const indexed = useMemo(() => indexDeckHtml(html), [html]);
  const document = useMemo(
    () => extractSingleSlideDocument(indexed, slideId),
    [indexed, slideId],
  );

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    if (el.clientWidth > 0) {
      setAvail({ width: el.clientWidth, height: el.clientHeight });
    }
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setAvail({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={boxRef} className="w-full h-full flex items-center justify-center min-w-0 min-h-0">
      <div
        className="overflow-hidden teka-portfolio-slide-frame"
        style={{ width: box.width, height: box.height }}
      >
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
            transform: `scale(${box.scale})`,
            transformOrigin: 'top left',
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
});
