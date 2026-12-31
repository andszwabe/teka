import { useLayoutEffect, useState } from 'react';

/**
 * Measures how much taller than `rowHeight` the row with open photos is. The last measurement is
 * kept while the row is scrolled out of the rendered range, so the list keeps its height.
 * Put `rowRef` on the open row only.
 */
export function useOpenRowExtra(openId: string | null, rowHeight: number) {
  const [row, rowRef] = useState<HTMLLIElement | null>(null);
  const [measured, setMeasured] = useState<{ id: string; height: number } | null>(null);

  useLayoutEffect(() => {
    if (!row || openId === null) return undefined;
    const measure = () => {
      const { height } = row.getBoundingClientRect?.() ?? { height: 0 };
      if (height <= 0) return;
      setMeasured((prev) =>
        prev?.id === openId && prev.height === height ? prev : { id: openId, height },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    // Photos rewrap when the width changes.
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [row, openId]);

  const extra =
    openId !== null && measured?.id === openId ? Math.max(0, measured.height - rowHeight) : 0;
  return { extra, rowRef };
}
