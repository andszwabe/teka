/** Typed Portfolio version names that are not saved yet, one entry per vault, archive and version. */
import type { DraftStore } from '../../lib/draft-store';

export interface VersionNameDraft {
  text: string;
  /** The saved name this is compared with. */
  saved: string;
  /** Saves of this name still running. */
  sending: number;
}

/** While a save is running, even the old name typed back is not saved yet. */
export function isVersionNameUnsaved(draft: VersionNameDraft): boolean {
  const name = draft.text.trim();
  return name !== '' && (name !== draft.saved || draft.sending > 0);
}

/** Records how one save ended. Only the name it saved is cleared, never one typed since. */
export function settleVersionName(
  store: DraftStore<VersionNameDraft>,
  key: string,
  sent: string,
  ok: boolean,
): void {
  const draft = store.get(key);
  // Cancelled or deleted in the meantime.
  if (!draft) return;
  const next = {
    ...draft,
    saved: ok ? sent : draft.saved,
    sending: Math.max(0, draft.sending - 1),
  };
  if (next.sending === 0 && next.text.trim() === next.saved) store.delete(key);
  else store.set(key, next);
}
