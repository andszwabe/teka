import React, { useEffect, useRef, useState } from 'react';
import { ImageThumb } from '../../components/ImageThumb';

/** Calls `onNear` once, when the element comes near view. Returns how to stop waiting. */
export type NearViewWatch = (element: Element, onNear: () => void) => () => void;

/** How far outside the view a picture starts to load. */
const NEAR = '400px';

/** One observer shared by all the pictures of a list. */
export function createNearViewWatch(): NearViewWatch {
  const waiting = new Map<Element, () => void>();
  let observer: IntersectionObserver | null = null;

  return (element, onNear) => {
    if (typeof IntersectionObserver === 'undefined') {
      onNear();
      return () => undefined;
    }
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          waiting.get(entry.target)?.();
          waiting.delete(entry.target);
          observer?.unobserve(entry.target);
        }
      },
      // `scrollMargin` widens the view of the pane that scrolls; `rootMargin` only that of the window.
      { rootMargin: NEAR, scrollMargin: NEAR } as IntersectionObserverInit,
    );
    waiting.set(element, onNear);
    observer.observe(element);
    return () => {
      waiting.delete(element);
      observer?.unobserve(element);
    };
  };
}

/** A small thumbnail that keeps its square space and asks for the picture only when near view. */
export const NearViewThumb: React.FC<{ src: string | null; alt: string; watch: NearViewWatch }> = ({
  src,
  alt,
  watch,
}) => {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (near || !ref.current) return;
    return watch(ref.current, () => setNear(true));
  }, [near, watch]);

  return (
    <span ref={ref} className="block">
      <ImageThumb src={near ? src : null} alt={alt} size="sm" fallback={near ? undefined : <span />} />
    </span>
  );
};
