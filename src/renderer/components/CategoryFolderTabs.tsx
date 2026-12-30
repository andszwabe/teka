import React, { useRef } from 'react';
import type { ViewMode } from '../../shared/types';

export type PrimaryCategoryTab = 'artworks' | 'events' | 'venues' | 'people';

export const PRIMARY_TABS: ReadonlyArray<{ id: PrimaryCategoryTab; label: string }> = [
  { id: 'artworks', label: 'Artworks' },
  { id: 'events', label: 'Events' },
  { id: 'venues', label: 'Venues' },
  { id: 'people', label: 'People' },
];

export const CATEGORY_TABPANEL_ID = 'category-tabpanel';

export function isPrimaryCategoryTab(mode: ViewMode): mode is PrimaryCategoryTab {
  return mode === 'artworks' || mode === 'events' || mode === 'venues' || mode === 'people';
}

export function getCategoryTabDomId(id: PrimaryCategoryTab): string {
  return `category-tab-${id}`;
}

export function resolveCategoryTabKey(
  key: string,
  currentIndex: number,
  count: number,
  modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
): number | null {
  if (modifiers.altKey || modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey) {
    return null;
  }
  if (count <= 0) return null;
  if (key === 'ArrowRight') return (currentIndex + 1) % count;
  if (key === 'ArrowLeft') return (currentIndex - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export interface CategoryFolderTabsProps {
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
}

export const CategoryFolderTabs: React.FC<CategoryFolderTabsProps> = ({
  viewMode,
  onViewModeChange,
}) => {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasActiveCategory = isPrimaryCategoryTab(viewMode);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number, id: PrimaryCategoryTab) => {
    if (
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      (e.key === 'Enter' || e.key === ' ')
    ) {
      e.preventDefault();
      onViewModeChange(id);
      return;
    }

    const nextIdx = resolveCategoryTabKey(e.key, idx, PRIMARY_TABS.length, {
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
    });
    if (nextIdx === null) return;
    e.preventDefault();
    tabRefs.current[nextIdx]?.focus();
  };

  return (
    <div className="category-folder-tabs" role="tablist" aria-label="Categories">
      {PRIMARY_TABS.map((tab, idx) => {
        const active = viewMode === tab.id;
        const isTabStop = active || (!hasActiveCategory && idx === 0);
        return (
          <button
            key={tab.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            id={getCategoryTabDomId(tab.id)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={active ? CATEGORY_TABPANEL_ID : undefined}
            tabIndex={isTabStop ? 0 : -1}
            data-testid={`view-tab-${tab.id}`}
            onClick={() => onViewModeChange(tab.id)}
            onKeyDown={(e) => handleKeyDown(e, idx, tab.id)}
            className={`category-tab-btn${active ? ' active' : ''}`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
};
