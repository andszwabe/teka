import { useEffect, useRef, type RefObject } from 'react';
import { isEditableFocusTarget, isInteractiveKeyboardTarget } from './keyboard-focus';

/** Every card the arrow keys can reach carries this attribute, in the order it is shown. */
export const ARROW_CARD_SELECTOR = '[data-arrow-card="true"]';

/** Where Tab or an arrow key left the focus; a click with the mouse shows no ring. */
export const ARROW_CARD_FOCUS_CLASS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--text-primary)]';

const COVERING_SELECTORS = ['[role="dialog"]', '[aria-modal="true"]', '[data-testid="loupe-overlay"]'];

function isCovered(): boolean {
  return COVERING_SELECTORS.some((selector) => document.querySelector(selector));
}

/** F shows the photo large, as Space does. It also works on a focused button, but never while typing. */
export function isLargePhotoKey(event: KeyboardEvent): boolean {
  if (event.key !== 'f' && event.key !== 'F') return false;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return false;
  }
  return !isEditableFocusTarget(event.target) && !isCovered();
}

export interface CardRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The card an arrow key leads to, or -1 when there is none. Left and right follow the order on the
 * page; up and down go to the nearest card in the next row, also across the headings between groups.
 */
export function arrowCardTarget(
  rects: readonly CardRect[],
  current: number,
  key: string,
): number {
  if (rects.length === 0) return -1;
  if (current < 0) return 0;
  if (key === 'ArrowRight') return current + 1 < rects.length ? current + 1 : -1;
  if (key === 'ArrowLeft') return current - 1;
  const from = rects[current];
  const down = key === 'ArrowDown';
  const inNextRows = rects
    .map((rect, index) => ({ rect, index }))
    .filter(({ rect }) =>
      down ? rect.top >= from.top + from.height - 1 : rect.top + rect.height <= from.top + 1,
    );
  if (inNextRows.length === 0) return -1;
  const rowTop = inNextRows.reduce(
    (best, { rect }) => (down ? Math.min(best, rect.top) : Math.max(best, rect.top)),
    inNextRows[0].rect.top,
  );
  const centre = (rect: CardRect) => rect.left + rect.width / 2;
  const distance = (rect: CardRect) => Math.abs(centre(rect) - centre(from));
  return inNextRows
    .filter(({ rect }) => Math.abs(rect.top - rowTop) <= 2)
    .reduce((best, entry) => (distance(entry.rect) < distance(best.rect) ? entry : best)).index;
}

export interface ArrowCardsOptions {
  containerRef: RefObject<HTMLElement | null>;
  /** The shot shown in the details panel; the arrows start from it when no card has the focus. */
  focusedShotKey?: string | null;
  onFocusShot?: (shotKey: string) => void;
  onOpenLoupe?: (shotKey: string) => void;
  /** Shift+arrow: put one shot at the place of another. */
  onMoveShot?: (shotKey: string, targetShotKey: string) => void;
}

function isPlainButton(target: HTMLElement | null): boolean {
  return target?.tagName === 'BUTTON' && !target.getAttribute('role');
}

/** Arrow keys walk the cards of a page, Space or F enlarges a shot, Shift+arrow moves it. */
export function useArrowCards(options: ArrowCardsOptions): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const isArrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key);
      const isLarge = isLargePhotoKey(event);
      if (!isArrow && !isLarge && event.key !== ' ') return;
      if (isCovered()) return;

      const { containerRef, focusedShotKey, onFocusShot, onOpenLoupe, onMoveShot } = latest.current;
      const cards = Array.from(
        containerRef.current?.querySelectorAll<HTMLElement>(ARROW_CARD_SELECTOR) ?? [],
      );
      if (cards.length === 0) return;
      const target = event.target as HTMLElement | null;
      const onCard = target ? cards.indexOf(target) : -1;
      // A plain button has no use for the arrows, so they work right after a click in the sidebar.
      const usable = isLarge || (isArrow && isPlainButton(target));
      if (onCard < 0 && isInteractiveKeyboardTarget(target) && !usable) return;
      const current =
        onCard >= 0
          ? onCard
          : cards.findIndex(
              (card) =>
                Boolean(focusedShotKey) && card.getAttribute('data-shot-key') === focusedShotKey,
            );
      const currentKey = cards[current]?.getAttribute('data-shot-key') ?? null;

      if (!isArrow) {
        // Space on a card without a shot is a click on it, which opens it; F does nothing there.
        if (!currentKey || !onOpenLoupe) return;
        event.preventDefault();
        onOpenLoupe(currentKey);
        return;
      }

      event.preventDefault();
      const next = arrowCardTarget(
        cards.map((card) => card.getBoundingClientRect()),
        current,
        event.key,
      );
      const card = cards[next];
      if (!card) return;
      const nextKey = card.getAttribute('data-shot-key');
      if (event.shiftKey) {
        if (currentKey && nextKey) onMoveShot?.(currentKey, nextKey);
        return;
      }
      card.focus();
      if (nextKey) onFocusShot?.(nextKey);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
