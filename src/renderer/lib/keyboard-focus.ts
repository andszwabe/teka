import { flushSync } from 'react-dom';

export interface BlurtableElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  blur?: () => void;
}

export interface EscapeKeyboardEventLike {
  key: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

export interface EscapeDocumentLike {
  activeElement?: unknown;
}

export interface EscapeWindowLike {
  document?: EscapeDocumentLike | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: EscapeKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: EscapeKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'image',
  'hidden',
]);

/**
 * Returns true if the element represents a text input, textarea, select, or
 * contentEditable surface where pressing Escape should blur focus first.
 */
export function isEditableFocusTarget(el: unknown): el is BlurtableElementLike {
  if (!el || typeof el !== 'object') return false;
  const candidate = el as BlurtableElementLike;
  if (candidate.isContentEditable === true) return true;
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = typeof candidate.type === 'string' ? candidate.type.toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

/**
 * Returns true if the element represents a rich-text editor (contentEditable or marked with
 * `data-rich-text-editor="true"`), where formatting keys such as Ctrl/Cmd+B should be ignored.
 * Plain `<input>` and `<textarea>` elements return false unless explicitly marked.
 */
export function isRichTextEditorElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const candidate = el as KeyboardTargetLike;
  if (candidate.isContentEditable === true) return true;
  if (typeof candidate.getAttribute === 'function') {
    const ce = candidate.getAttribute('contenteditable');
    if (ce === 'true' || ce === '') return true;
    if (candidate.getAttribute('data-rich-text-editor') === 'true') return true;
  }
  if (typeof candidate.closest === 'function') {
    if (
      candidate.closest(
        '[contenteditable="true"], [contenteditable=""], [data-rich-text-editor="true"]',
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the event target or document.activeElement is inside a rich-text editor.
 */
export function isRichTextEditorTarget(
  eventTarget: unknown,
  doc?: EscapeDocumentLike | null,
): boolean {
  if (isRichTextEditorElement(eventTarget)) return true;
  if (doc && isRichTextEditorElement(doc.activeElement)) return true;
  return false;
}

/**
 * Resolves the active editable element from the keyboard event target or document.activeElement.
 */
export function resolveActiveEditableElement(
  eventTarget: unknown,
  doc?: EscapeDocumentLike | null,
): BlurtableElementLike | null {
  if (isEditableFocusTarget(eventTarget)) {
    return eventTarget;
  }
  if (doc && isEditableFocusTarget(doc.activeElement)) {
    return doc.activeElement;
  }
  return null;
}

/**
 * When Escape is pressed inside an editable element, blurs that element and
 * stops event propagation so enclosing modals or shortcuts do not fire on the
 * same keypress.
 */
export function handleEscapeToBlur(
  event: EscapeKeyboardEventLike,
  doc?: EscapeDocumentLike | null,
): boolean {
  if (event.key !== 'Escape') return false;
  const activeEditable = resolveActiveEditableElement(event.target, doc);
  if (!activeEditable) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  activeEditable.blur?.();
  return true;
}

/**
 * Makes the focused field hand over what is typed in it, as leaving it with the mouse would. Date and list
 * fields do that on blur, and a field that is taken off the page never gets one. The prototype method is
 * called because these fields read a call to their own `blur()` as Escape and drop the text.
 */
export function commitFocusedField(): void {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return;
  const active = document.activeElement;
  if (!isEditableFocusTarget(active)) return;
  flushSync(() => HTMLElement.prototype.blur.call(active));
}

export interface KeyboardTargetLike {
  tagName?: string;
  type?: string;
  href?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => KeyboardTargetLike | null;
}

const INTERACTIVE_ROLES = new Set([
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'option',
  'combobox',
  'listbox',
  'slider',
  'textbox',
  'spinbutton',
  'searchbox',
]);

const INTERACTIVE_ANCESTOR_SELECTOR =
  'button, a[href], summary, input, textarea, select, [contenteditable="true"], [contenteditable=""]';

const INTERACTIVE_ROLE_ANCESTOR_SELECTOR =
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="listbox"], [role="slider"]';

const DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';

function isNonCardInteractiveRole(el: KeyboardTargetLike): boolean {
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role')?.toLowerCase() : null;
  if (!role) return false;
  if (role === 'button') {
    return el.getAttribute?.('data-testid') !== 'stack-card';
  }
  return INTERACTIVE_ROLES.has(role);
}

/**
 * Returns true if the event target is an interactive control (or inside one) where
 * gallery-level Space/Arrow shortcuts must not steal activation. A gallery `stack-card`
 * itself keeps returning false so Space/Arrows still navigate and open the loupe.
 */
export function isInteractiveKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  if (isEditableFocusTarget(target)) return true;
  const el = target as KeyboardTargetLike;

  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (tag === 'A' && (Boolean(el.href) || Boolean(el.getAttribute?.('href')))) {
    return true;
  }
  if (isNonCardInteractiveRole(el)) {
    return true;
  }
  if (typeof el.closest === 'function') {
    if (el.closest(DIALOG_SELECTOR)) return true;
    if (el.closest(INTERACTIVE_ANCESTOR_SELECTOR)) return true;
    const roleEl = el.closest(INTERACTIVE_ROLE_ANCESTOR_SELECTOR);
    if (roleEl && isNonCardInteractiveRole(roleEl)) return true;
  }
  return false;
}

/**
 * Returns true when the gallery grid window keydown handler should process the event
 * (no modifier keys, no open modal dialog, and target is not an interactive control).
 */
export function shouldGalleryGridHandleKeyEvent(
  event: {
    target?: unknown;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
  },
  doc?: { querySelector?: (selector: string) => unknown } | null,
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const activeDoc = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc;
  if (activeDoc?.querySelector?.(DIALOG_SELECTOR)) return false;
  if (isInteractiveKeyboardTarget(event.target)) return false;
  return true;
}

/**
 * Attaches a capture-phase keydown listener on window that blurs any focused
 * editable control on Escape before modal or global Escape handlers run.
 */
export function attachEscapeBlurListener(
  win: EscapeWindowLike | null | undefined,
  doc?: EscapeDocumentLike | null,
): () => void {
  if (!win) return () => {};
  const handleKey = (e: EscapeKeyboardEventLike) => {
    const globalDoc = (globalThis as { document?: EscapeDocumentLike | null }).document ?? null;
    const activeDoc = doc !== undefined ? doc : (win.document ?? globalDoc);
    handleEscapeToBlur(e, activeDoc);
  };
  win.addEventListener('keydown', handleKey, true);
  return () => win.removeEventListener('keydown', handleKey, true);
}
