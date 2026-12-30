/** Pure helpers for the Portfolio screens: wording and list order. No engine rules live here. */
import type {
  ImageStack,
} from '../../../shared/types';
import type {
  PortfolioMaster,
  PortfolioReply,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../../shared/ipc';

export type PortfolioFailure = Extract<PortfolioReply<never>, { ok: false }>;

export const READ_ONLY_MESSAGE =
  'This portfolio was saved by a newer version of TEKA. You can look at it here but not change it. Update TEKA to make changes.';

export const CONFLICT_MESSAGE =
  'The portfolio changed outside TEKA, for example through syncing. TEKA loaded the newer copy and did not save your last change. Please check it and make the change again.';

export function failureMessage(failure: Pick<PortfolioFailure, 'code'>): string {
  switch (failure.code) {
    case 'CONFLICT':
      return CONFLICT_MESSAGE;
    case 'NEWER_SCHEMA':
      return READ_ONLY_MESSAGE;
    case 'CORRUPT_FILE':
      return 'A portfolio file is damaged. TEKA did not change it. Bring back an earlier copy from your backup or sync history, then try again.';
    case 'NO_VAULT':
    case 'VAULT_NOT_AVAILABLE':
      return 'The vault folder is not available. Nothing was changed. Reconnect it, then try again.';
    case 'VALIDATION_ERROR':
      return 'TEKA could not save that value. Nothing was changed. Try a different value.';
    default:
      return 'TEKA could not read or save the portfolio. Nothing was changed. Check that the vault folder is available, then try again.';
  }
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** The order on screen: saved order first, then anything new in the engine's own order. */
export function displayOrder(saved: readonly string[], fallback: readonly string[]): string[] {
  const available = new Set(fallback);
  const known = unique(saved).filter((id) => available.has(id));
  return unique([...known, ...fallback]);
}

/** Saves a new visible order without forgetting the place of works that are not showing now. */
export function mergeOrder(saved: readonly string[], visible: readonly string[]): string[] {
  const result = [...visible];
  const previous = unique(saved);
  previous.forEach((id, index) => {
    if (result.includes(id)) return;
    const before = index > 0 ? result.indexOf(previous[index - 1]) : -1;
    result.splice(before + 1, 0, id);
  });
  return result;
}

export function moveItem(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function versionWorkCount(version: PortfolioVersion, workIds: readonly string[]): number {
  const listed = new Set(version.selection.ids);
  const follow = version.selection.mode === 'follow';
  return workIds.filter((id) => (follow ? !listed.has(id) : listed.has(id))).length;
}

export function imageSrc(imageKey: string): string {
  return `teka-portfolio://img/${encodeURIComponent(imageKey)}?size=preview`;
}

export function coverShot(work: PortfolioSnapshotWork, master: PortfolioMaster) {
  const shown = work.shots.filter((s) => !master.excludedShots.includes(s.id));
  return shown.find((s) => s.isCover) ?? shown[0] ?? null;
}

const isMarked = (stack: ImageStack): boolean =>
  Boolean(stack.metadata?.destinations.includes('portfolio'));

const workIdsOf = (stack: ImageStack): string[] =>
  (stack.metadata?.artworks ?? []).flatMap((a) => (a.invNo?.trim() ? [a.invNo.trim()] : []));

/**
 * Which photos carry the Portfolio mark for a work, and which other works would leave the
 * portfolio with it because their only mark is on one of those shared photos.
 */
export function planRemoval(stacks: readonly ImageStack[], workId: string) {
  const affected = stacks.filter((s) => isMarked(s) && workIdsOf(s).includes(workId));
  const stillMarked = new Set(
    stacks.filter((s) => isMarked(s) && !affected.includes(s)).flatMap(workIdsOf),
  );
  const alsoRemoved = unique(affected.flatMap(workIdsOf)).filter(
    (id) => id !== workId && !stillMarked.has(id),
  );
  const items = affected.map((stack) => {
    const metadata = stack.metadata!;
    return {
      shotKey: stack.shotKey,
      metadata: {
        ...metadata,
        destinations: metadata.destinations.filter((d) => d !== 'portfolio'),
        ...(metadata.keywords
          ? { keywords: metadata.keywords.filter((k) => k.toLowerCase() !== 'dest:portfolio') }
          : {}),
      },
    };
  });
  return { items, alsoRemoved };
}
