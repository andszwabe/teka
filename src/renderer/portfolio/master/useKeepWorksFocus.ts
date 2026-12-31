import React, { useLayoutEffect, useRef } from 'react';

const BULK_PREFIX = 'portfolio-works-bulk-';

interface Input {
  shownIds: readonly string[];
  filter: string;
  /** Scrolls a windowed list so that the row at `index` gets rendered. */
  scrollToRow: (index: number) => void;
}

/**
 * Keeps keyboard focus in the Works list when the focused control goes away: its work leaves the
 * filtered list, or a bulk button has nothing left to change. Focus that is anywhere else stays put.
 * Put `sectionProps` on the element that holds the filters, the bulk buttons and the list.
 */
export function useKeepWorksFocus({ shownIds, filter, scrollToRow }: Input) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const focusedRef = useRef<HTMLElement | null>(null);
  const previousIdsRef = useRef(shownIds);
  /** A row button that is waiting for its row to be scrolled into the rendered range. */
  const pendingRef = useRef<{ workId: string; slot: number } | null>(null);

  useLayoutEffect(() => {
    const previousIds = previousIdsRef.current;
    previousIdsRef.current = shownIds;
    const section = sectionRef.current;
    const focused = focusedRef.current;
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!section || !focused) return;
    const active = document.activeElement;
    if (active !== focused && active !== document.body) return;

    const byTestId = (testId: string) =>
      section.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    const enabled = (testId: string) => {
      const el = byTestId(testId);
      return el && !el.hasAttribute('disabled') ? el : null;
    };
    const rowOf = (workId: string) =>
      Array.from(section.querySelectorAll('li')).find(
        (li) => li.getAttribute('data-work-id') === workId,
      );
    const focusRowButton = (workId: string, slot: number) => {
      const buttons = rowOf(workId)?.querySelectorAll('button');
      if (!buttons) return false;
      // The last button is Leave out / Include.
      ((buttons[slot] ?? buttons[buttons.length - 1]) as HTMLElement).focus();
      return true;
    };
    const focusFilter = () => byTestId(`portfolio-works-filter-${filter}`)?.focus();

    if (pending) {
      focusRowButton(pending.workId, pending.slot);
      return;
    }

    const testId = focused.getAttribute('data-testid') ?? '';
    if (testId.startsWith(BULK_PREFIX)) {
      if (!focused.hasAttribute('disabled')) return;
      const other = `${BULK_PREFIX}${testId === `${BULK_PREFIX}include` ? 'exclude' : 'include'}`;
      const target = enabled(other);
      if (target) target.focus();
      else focusFilter();
      return;
    }

    if (section.contains(focused)) return;
    let row: Node | null = focused;
    while (row && !(row as Element).getAttribute?.('data-work-id')) row = row.parentNode;
    if (!row) return;
    const li = row as Element;
    const workId = li.getAttribute('data-work-id')!;
    const slot = Array.from(li.querySelectorAll('button') as ArrayLike<Element>).indexOf(focused);

    const shown = new Set(shownIds);
    if (shown.has(workId)) {
      // Either the row was drawn anew, or it is only scrolled out of the rendered range.
      if (!focusRowButton(workId, slot)) focusedRef.current = null;
      return;
    }
    const at = previousIds.indexOf(workId);
    if (at < 0) return;
    const next =
      previousIds.slice(at + 1).find((id) => shown.has(id)) ??
      previousIds
        .slice(0, at)
        .reverse()
        .find((id) => shown.has(id));
    if (next === undefined) {
      focusFilter();
    } else if (!focusRowButton(next, slot)) {
      pendingRef.current = { workId: next, slot };
      scrollToRow(shownIds.indexOf(next));
    }
  });

  const sectionProps = {
    ref: sectionRef,
    onFocus: (e: React.FocusEvent) => {
      focusedRef.current = e.target as HTMLElement;
    },
    onBlur: (e: React.FocusEvent) => {
      // Switching to another window blurs without moving focus.
      if (document.activeElement !== e.target) focusedRef.current = null;
    },
  };
  return sectionProps;
}
