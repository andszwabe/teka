import type React from 'react';
import { useEffect, useRef } from 'react';

function isElementNode(node: Node): node is HTMLElement {
  return node.nodeType === 1;
}

function isHiddenSubtree(el: HTMLElement): boolean {
  if (el.hasAttribute?.('hidden')) return true;
  if (el.getAttribute?.('aria-hidden') === 'true') return true;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
  return false;
}

function isFocusableElement(el: HTMLElement): boolean {
  const disabled =
    (el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)
      .disabled === true || el.hasAttribute?.('disabled');
  if (disabled) return false;

  const tabIndexAttr = el.getAttribute?.('tabindex');
  if (tabIndexAttr === '-1') return false;
  if (el.tabIndex === -1 && tabIndexAttr !== null && tabIndexAttr !== undefined) return false;

  const tag = el.tagName?.toUpperCase();
  if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const inputType = (el.getAttribute?.('type') ?? (el as HTMLInputElement).type ?? 'text').toLowerCase();
    return inputType !== 'hidden';
  }
  if (tag === 'A' && Boolean(el.getAttribute?.('href'))) return true;

  if (tabIndexAttr !== null && tabIndexAttr !== undefined && tabIndexAttr !== '') {
    const parsed = Number(tabIndexAttr);
    return Number.isFinite(parsed) && parsed >= 0;
  }
  return false;
}

/**
 * Returns focusable descendants in DOM order using childNodes traversal so it works identically
 * in browsers and lightweight test DOMs without compound CSS selector support.
 */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const visit = (node: Node) => {
    const children = node.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!isElementNode(child) || isHiddenSubtree(child)) continue;
      if (isFocusableElement(child)) out.push(child);
      visit(child);
    }
  };
  visit(container);
  return out;
}

/** Keeps Tab / Shift+Tab cycling within an open modal dialog container. */
export function trapDialogTabKey(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  container: HTMLElement | null,
): void {
  if (e.key !== 'Tab' || !container) return;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    e.preventDefault();
    container.focus?.();
    return;
  }
  const active = (typeof document !== 'undefined' ? document.activeElement : null) as
    | HTMLElement
    | null;
  if (e.shiftKey) {
    if (!active || active === focusables[0] || !container.contains?.(active)) {
      e.preventDefault();
      focusables[focusables.length - 1].focus?.();
    }
    return;
  }
  if (!active || active === focusables[focusables.length - 1] || !container.contains?.(active)) {
    e.preventDefault();
    focusables[0].focus?.();
  }
}

/** Moves focus into a dialog on open and restores it to the prior trigger on close/unmount. */
export function useDialogFocus(
  open: boolean,
  dialogRef: React.RefObject<HTMLElement | null>,
  initialFocusRef?: React.RefObject<HTMLElement | null>,
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      previousFocusRef.current =
        (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null) ??
        null;
      const target =
        initialFocusRef?.current ??
        (dialogRef.current ? getFocusableElements(dialogRef.current)[0] : null) ??
        dialogRef.current;
      target?.focus?.();
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof document !== 'undefined' && document.contains(prev)) {
        prev.focus?.();
      }
    }
  }, [open, dialogRef, initialFocusRef]);

  useEffect(() => {
    return () => {
      if (!wasOpenRef.current) return;
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof document !== 'undefined' && document.contains(prev)) {
        prev.focus?.();
      }
    };
  }, []);
}
