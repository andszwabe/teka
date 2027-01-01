import { useCallback, useSyncExternalStore } from 'react';
import type { DraftStore } from './draft-store';

type Next<T> = T | null | ((current: T | null) => T | null);

/** A form's draft held in a store above the form, so closing the screen does not lose typing. */
export function useStoredDraft<T>(
  store: DraftStore<T>,
  key: string,
): [T | null, (next: Next<T>) => void] {
  const read = () => store.get(key) ?? null;
  const draft = useSyncExternalStore(store.subscribe, read, read);
  const setDraft = useCallback(
    (next: Next<T>) => {
      const value =
        typeof next === 'function'
          ? (next as (current: T | null) => T | null)(store.get(key) ?? null)
          : next;
      if (value === null) store.delete(key);
      else store.set(key, value);
    },
    [store, key],
  );
  return [draft, setDraft];
}
