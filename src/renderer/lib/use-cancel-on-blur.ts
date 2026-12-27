import { useEffect, useRef, type RefObject } from 'react';

/**
 * The app's global Escape listener leaves a field by calling `element.blur()` and stops the
 * keydown, so the field never sees Escape. This runs `onCancel` before such a programmatic blur,
 * which keeps Escape apart from a mouse or Tab leave (those never call `blur()`).
 */
export function useCancelOnBlurCall(
  ref: RefObject<HTMLInputElement | null>,
  onCancel: () => void,
): void {
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  // No dependency list: the input can unmount and remount while the component stays.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const hadOwnBlur = Object.prototype.hasOwnProperty.call(el, 'blur');
    const originalBlur = el.blur;
    el.blur = function blurAsCancel(this: HTMLInputElement) {
      cancelRef.current();
      originalBlur.call(this);
    };
    return () => {
      if (hadOwnBlur) el.blur = originalBlur;
      else delete (el as { blur?: unknown }).blur;
    };
  });
}
