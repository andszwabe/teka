import { canEditShot, type CardDraft } from './ingest-draft';

/**
 * Undo for changes to the shots of an import. A step holds only what it changed, so undoing it never
 * takes back something typed on a shot since: that shot is left as it is.
 */
export interface DraftChange {
  from: Partial<CardDraft>;
  to: Partial<CardDraft>;
}

export type DraftChanges = Record<string, DraftChange>;

type Drafts = Readonly<Record<string, CardDraft>>;
type DraftKey = keyof CardDraft;
type Marks = Record<string, boolean | undefined>;

/** Notes about who decided a field, kept per field; they follow the values and are merged one by one. */
const MARK_KEYS: readonly DraftKey[] = ['dirtyFields', 'autofilledFields'];
/** A work made from a shot stays: another shot may already point at it. */
const KEPT_KEYS: readonly DraftKey[] = ['createdWorks', 'committedAt'];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What changed between two states of the shots; null when nothing did. */
export function diffDrafts(before: Drafts, after: Drafts): DraftChanges | null {
  const changes: DraftChanges = {};
  for (const [cardId, next] of Object.entries(after)) {
    const previous = before[cardId];
    if (!previous || previous === next) continue;
    const from: Record<string, unknown> = {};
    const to: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)]) as Set<DraftKey>;
    for (const key of keys) {
      if (KEPT_KEYS.includes(key) || same(previous[key], next[key])) continue;
      from[key] = previous[key];
      to[key] = next[key];
    }
    if (Object.keys(to).length > 0) changes[cardId] = { from, to };
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

function mergeMarks(current: Marks | undefined, now: Marks | undefined, wanted: Marks | undefined): Marks {
  const merged: Marks = { ...current };
  for (const name of new Set([...Object.keys(now ?? {}), ...Object.keys(wanted ?? {})])) {
    if (now?.[name] === wanted?.[name]) continue;
    if (wanted?.[name] === undefined) delete merged[name];
    else merged[name] = wanted[name];
  }
  return merged;
}

/**
 * Puts a step back (`undo`) or does it again (`redo`). Shots already in the vault, and shots whose
 * changed fields hold something else by now, keep what they have.
 */
export function applyDraftChanges(
  drafts: Drafts,
  changes: DraftChanges,
  direction: 'undo' | 'redo',
): { drafts: Record<string, CardDraft>; changedCardIds: string[] } {
  const next: Record<string, CardDraft> = { ...drafts };
  const changedCardIds: string[] = [];
  for (const [cardId, change] of Object.entries(changes)) {
    const current = drafts[cardId];
    if (!current || !canEditShot(current)) continue;
    const now = direction === 'undo' ? change.to : change.from;
    const wanted = direction === 'undo' ? change.from : change.to;
    const keys = Object.keys(now) as DraftKey[];
    const values = keys.filter((key) => !MARK_KEYS.includes(key));
    if (!values.every((key) => same(current[key], now[key]))) continue;
    const restored: Record<string, unknown> = { ...current };
    for (const key of keys) {
      restored[key] = MARK_KEYS.includes(key)
        ? mergeMarks(current[key] as Marks, now[key] as Marks, wanted[key] as Marks)
        : wanted[key];
    }
    next[cardId] = restored as unknown as CardDraft;
    changedCardIds.push(cardId);
  }
  return { drafts: next, changedCardIds };
}
