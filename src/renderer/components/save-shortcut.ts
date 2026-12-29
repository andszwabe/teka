import { useEffect } from 'react';
import { commitFocusedField, isEditableFocusTarget } from '../lib/keyboard-focus';
import { hasOpenDialog } from './TopBar';

/**
 * Ctrl+S (Cmd+S on macOS) clicks the Save button on screen, exactly as the user would. The text in
 * the focused field is handed over first, so the last word typed is saved too.
 */

export interface SaveShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  preventDefault: () => void;
}

export function isSaveShortcut(event: SaveShortcutEventLike): boolean {
  if (!event.ctrlKey && !event.metaKey) return false;
  return event.key.toLowerCase() === 's' && !event.altKey && !event.shiftKey;
}

interface FocusedFieldLike {
  focus: () => void;
  getAttribute?: (name: string) => string | null;
}

export interface SaveShortcutOptions {
  /** CSS selector of the Save button. */
  selector: string;
  /** The button is inside a dialog itself. A dialog in front of the button always blocks the key. */
  insideDialog?: boolean;
}

/**
 * Runs a shortcut pressed while typing: the text in the field counts, and typing goes on where it
 * was. A field with a list would open the list again, so that one stays closed.
 */
export function runWithTypedText<T>(doc: Document, run: () => T): T {
  const field = doc.activeElement as unknown as FocusedFieldLike | null;
  commitFocusedField();
  const result = run();
  if (field && isEditableFocusTarget(field) && field.getAttribute?.('role') !== 'combobox') {
    field.focus();
  }
  return result;
}

/** Returns true when it clicked the button. A disabled or missing button means nothing is saved. */
export function handleSaveShortcut(
  event: SaveShortcutEventLike,
  options: SaveShortcutOptions,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): boolean {
  if (event.defaultPrevented || !isSaveShortcut(event) || !doc) return false;
  const covered = options.insideDialog
    ? doc.querySelectorAll('[aria-modal="true"]').length > 1
    : hasOpenDialog(doc);
  if (covered) return false;
  event.preventDefault();
  return runWithTypedText(doc, () => {
    const button = doc.querySelector(options.selector) as HTMLButtonElement | null;
    const canSave = Boolean(button && !button.disabled);
    if (canSave) button?.click();
    return canSave;
  });
}

/** Wires the Save button for as long as the selector is set. */
export function useSaveShortcut(selector: string | null, insideDialog = false): void {
  useEffect(() => {
    if (!selector || typeof window === 'undefined') return undefined;
    const onKey = (event: KeyboardEvent) => {
      handleSaveShortcut(event, { selector, insideDialog });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selector, insideDialog]);
}
