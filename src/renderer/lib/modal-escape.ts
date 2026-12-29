import { useEffect, useRef } from 'react';
import { handleEscapeToBlur, type EscapeDocumentLike } from './keyboard-focus';

export interface ModalKeyboardEventLike {
  key: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

export interface ModalWindowLike {
  document?: EscapeDocumentLike | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

/** The dialogs open in each window, in the order they opened. */
const openModals = new WeakMap<object, symbol[]>();

/** Escape closes the dialog opened last; the ones under it stay. */
export function attachModalEscapeListener(
  win: ModalWindowLike | null | undefined,
  onDismiss: () => void,
): () => void {
  if (!win) return () => {};
  const token = Symbol('modal');
  openModals.set(win, [...(openModals.get(win) ?? []), token]);
  const handleKey = (e: ModalKeyboardEventLike) => {
    if (e.key !== 'Escape') return;
    if (openModals.get(win)?.at(-1) !== token) return;
    const activeDoc =
      win.document !== undefined
        ? win.document
        : typeof document !== 'undefined'
          ? document
          : null;
    if (handleEscapeToBlur(e, activeDoc)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    onDismiss();
  };
  win.addEventListener('keydown', handleKey, true);
  return () => {
    win.removeEventListener('keydown', handleKey, true);
    openModals.set(
      win,
      (openModals.get(win) ?? []).filter((open) => open !== token),
    );
  };
}

/** While `open`, Escape answers the question on screen with `onEscape` and reaches nothing behind it. */
export function useModalEscape(open: boolean, onEscape?: () => void): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    return attachModalEscapeListener(window as unknown as ModalWindowLike, () =>
      latest.current?.(),
    );
  }, [open]);
}
