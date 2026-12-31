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

export type CategoryTabShortcut =
  | { kind: 'select'; index: number }
  | { kind: 'cycle'; delta: 1 | -1 };

/**
 * Browser-style category tab keys, active in Browse: Ctrl/Cmd+Shift+Tab cycles the tabs forward
 * (left to right, looping), and Ctrl/Cmd+1..4 pick Artworks, Events, Venues and People.
 * Ctrl/Cmd+Tab is left free for future application tabs, and Alt is left alone too.
 */
export function resolveCategoryTabShortcut(
  key: string,
  modifiers: CategoryTabShortcutModifiers,
): CategoryTabShortcut | null {
  if ((!modifiers.ctrlKey && !modifiers.metaKey) || modifiers.altKey) return null;
  if (key === 'Tab') {
    return modifiers.shiftKey ? { kind: 'cycle', delta: 1 } : null;
  }
  if (modifiers.shiftKey) return null;
  const n = Number(key);
  if (Number.isInteger(n) && n >= 1 && n <= PRIMARY_TABS.length) {
    return { kind: 'select', index: n - 1 };
  }
  return null;
}

export interface CategoryTabShortcutModifiers {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** The category tab a browser-style shortcut lands on, or null when the key is not one. */
export function categoryTabShortcutTarget(
  viewMode: ViewMode,
  key: string,
  modifiers: CategoryTabShortcutModifiers,
): PrimaryCategoryTab | null {
  const action = resolveCategoryTabShortcut(key, modifiers);
  if (!action) return null;
  if (action.kind === 'select') return PRIMARY_TABS[action.index]?.id ?? null;
  const current = PRIMARY_TABS.findIndex((tab) => tab.id === viewMode);
  const next =
    current < 0
      ? action.delta === 1
        ? 0
        : PRIMARY_TABS.length - 1
      : (current + action.delta + PRIMARY_TABS.length) % PRIMARY_TABS.length;
  return PRIMARY_TABS[next]?.id ?? null;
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
