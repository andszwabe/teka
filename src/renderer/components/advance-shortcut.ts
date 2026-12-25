import { useEffect } from 'react';
import { hasOpenDialog } from './TopBar';

/**
 * One shortcut for every "continue to the next step" button: Ctrl+Enter (Cmd+Enter on macOS)
 * clicks the step's primary button, exactly as the artist would. The steps only name their
 * primary button; the behaviour lives here so Import, Classify, Describe and Review cannot drift.
 */

export interface AdvanceShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  preventDefault?: () => void;
}

/** True for Ctrl+Enter (and Cmd+Enter), and for nothing else — plain Enter keeps its meaning. */
export function isAdvanceShortcut(event: AdvanceShortcutEventLike): boolean {
  if (event.key !== 'Enter') return false;
  if (!event.ctrlKey && !event.metaKey) return false;
  return !event.altKey && !event.shiftKey;
}

export interface AdvanceShortcutDocumentLike {
  querySelector: (selector: string) => Element | null;
}

export interface AdvanceShortcutButtonLike {
  disabled?: boolean;
  click: () => void;
}

export interface AdvanceShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (event: AdvanceShortcutEventLike) => void,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (event: AdvanceShortcutEventLike) => void,
  ) => void;
}

export interface AdvanceShortcutOptions {
  /** CSS selector of the current step's primary button; `null` when the step has no next action. */
  selector: string | null;
  doc?: AdvanceShortcutDocumentLike | null;
}

/**
 * Handles one keydown for a step. Returns true only when it clicked the button, so the caller
 * never has to guess. A disabled button, a missing one, an already-handled key (a combobox that
 * took this Enter), or an open dialog means nothing happens — no error, no toast.
 *
 * The target is deliberately not inspected: inside a textarea Ctrl+Enter still advances, while a
 * plain Enter is untouched and keeps inserting newlines.
 */
export function handleAdvanceShortcut(
  event: AdvanceShortcutEventLike,
  options: AdvanceShortcutOptions,
): boolean {
  if (!options.selector || !isAdvanceShortcut(event)) return false;
  if (event.defaultPrevented) return false;
  const doc = options.doc ?? null;
  if (!doc || hasOpenDialog(doc)) return false;
  const target = doc.querySelector(options.selector) as AdvanceShortcutButtonLike | null;
  if (!target || target.disabled) return false;
  event.preventDefault?.();
  target.click();
  return true;
}

/** Attaches the shortcut to a window (a real one in the app, a fake one in tests). */
export function attachAdvanceShortcutListener(
  win: AdvanceShortcutWindowLike | null | undefined,
  options: AdvanceShortcutOptions,
): () => void {
  if (!win) return () => {};
  const listener = (event: AdvanceShortcutEventLike) => {
    handleAdvanceShortcut(event, options);
  };
  win.addEventListener('keydown', listener);
  return () => win.removeEventListener('keydown', listener);
}

/** Wires the current step's primary button for as long as that selector is on screen. */
export function useAdvanceShortcut(selector: string | null): void {
  useEffect(() => {
    if (!selector || typeof document === 'undefined' || typeof window === 'undefined') return;
    return attachAdvanceShortcutListener(window as unknown as AdvanceShortcutWindowLike, {
      selector,
      doc: document,
    });
  }, [selector]);
}
