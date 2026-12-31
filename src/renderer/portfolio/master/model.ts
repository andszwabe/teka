/** Pure helpers for Master's works list filtering, search, counts, and windowing. */
import type { PortfolioSnapshotWork } from '../../../shared/ipc';

export type WorksFilter = 'all' | 'included' | 'left-out';

export interface WorksCounts {
  all: number;
  included: number;
  leftOut: number;
}

export function normalizeSearchText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function matchesWorkSearch(
  work: Pick<PortfolioSnapshotWork, 'title' | 'titleSecondary'>,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  if (normalizeSearchText(work.title || 'Untitled').includes(normalizedQuery)) return true;
  return work.titleSecondary
    ? normalizeSearchText(work.titleSecondary).includes(normalizedQuery)
    : false;
}

export function filterWorks(
  works: readonly PortfolioSnapshotWork[],
  excludedSet: ReadonlySet<string>,
  query: string,
  filter: WorksFilter,
): { shown: PortfolioSnapshotWork[]; counts: WorksCounts } {
  const normalizedQuery = normalizeSearchText(query);
  const matched = normalizedQuery
    ? works.filter((w) => matchesWorkSearch(w, normalizedQuery))
    : [...works];
  let leftOut = 0;
  for (const w of matched) {
    if (excludedSet.has(w.id)) leftOut += 1;
  }
  const counts: WorksCounts = {
    all: matched.length,
    included: matched.length - leftOut,
    leftOut,
  };
  let shown: PortfolioSnapshotWork[];
  if (filter === 'included') {
    shown = matched.filter((w) => !excludedSet.has(w.id));
  } else if (filter === 'left-out') {
    shown = matched.filter((w) => excludedSet.has(w.id));
  } else {
    shown = matched;
  }
  return { shown, counts };
}

export interface ListWindow {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
  virtualized: boolean;
}

export function computeListWindow(input: {
  total: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  overscan: number;
  threshold: number;
  defaultViewport: number;
  /** The one row that is taller than `rowHeight`, and by how much. */
  openRow?: { index: number; extra: number };
}): ListWindow {
  if (input.total <= input.threshold) {
    return { start: 0, end: input.total, padTop: 0, padBottom: 0, virtualized: false };
  }
  const safeViewport = input.viewportHeight > 0 ? input.viewportHeight : input.defaultViewport;
  const safeScroll = Math.max(0, input.scrollTop);
  const openIndex = input.openRow && input.openRow.index >= 0 ? input.openRow.index : input.total;
  const extra = openIndex < input.total ? (input.openRow?.extra ?? 0) : 0;
  // Every scroll position inside the open row belongs to it; below it, rows start `extra` lower.
  const openBottom = (openIndex + 1) * input.rowHeight + extra;
  const firstVisible =
    safeScroll < openIndex * input.rowHeight
      ? Math.floor(safeScroll / input.rowHeight)
      : safeScroll < openBottom
        ? openIndex
        : Math.floor((safeScroll - extra) / input.rowHeight);
  const visibleCount = Math.max(1, Math.ceil(safeViewport / input.rowHeight));
  const start = Math.max(0, firstVisible - input.overscan);
  const end = Math.min(input.total, firstVisible + visibleCount + input.overscan);
  return {
    start,
    end,
    padTop: start * input.rowHeight + (openIndex < start ? extra : 0),
    padBottom:
      Math.max(0, (input.total - end) * input.rowHeight) +
      (openIndex >= end && openIndex < input.total ? extra : 0),
    virtualized: true,
  };
}
