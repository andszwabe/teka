/** Typed Portfolio introduction text that is not saved yet, one entry per vault. */
import type { DraftStore } from '../../lib/draft-store';

export type IntroTextKey = 'heading' | 'body' | 'contact';

export interface IntroTextDraft {
  text: string;
  /** The saved text this is compared with. */
  saved: string;
  /** Saves of this field still running. */
  sending: number;
}

export type IntroDraft = Partial<Record<IntroTextKey, IntroTextDraft>>;

export function isIntroDraftUnsaved(draft: IntroDraft): boolean {
  // A running save can still replace the saved text, even when this text matches it now.
  return Object.values(draft).some((field) => field.sending > 0 || field.text !== field.saved);
}

/** Changes one field. A field with nothing unsaved and no save running is dropped. */
export function updateIntroDraft(
  store: DraftStore<IntroDraft>,
  vaultKey: string,
  key: IntroTextKey,
  change: (field: IntroTextDraft | undefined) => IntroTextDraft | undefined,
): void {
  const draft = { ...store.get(vaultKey) };
  const next = change(draft[key]);
  if (next && (next.sending > 0 || next.text !== next.saved)) draft[key] = next;
  else delete draft[key];
  if (Object.keys(draft).length > 0) store.set(vaultKey, draft);
  else store.delete(vaultKey);
}
