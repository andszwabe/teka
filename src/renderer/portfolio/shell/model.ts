/** Pure helpers for the Portfolio screens: wording and list order. No engine rules live here. */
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
  const resultSet = new Set(result);
  const previous = unique(saved);
  previous.forEach((id, index) => {
    if (resultSet.has(id)) return;
    const before = index > 0 ? result.indexOf(previous[index - 1]) : -1;
    result.splice(before + 1, 0, id);
    resultSet.add(id);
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

export function versionWorkCount(
  version: PortfolioVersion,
  workIds: readonly string[],
  excludedWorks?: readonly string[],
): number {
  const leftOut = new Set(excludedWorks ?? []);
  const listed = new Set(version.selection.ids);
  const follow = version.selection.mode === 'follow';
  return workIds.filter(
    (id) => !leftOut.has(id) && (follow ? !listed.has(id) : listed.has(id)),
  ).length;
}

export function imageSrc(imageKey: string): string {
  return `teka-portfolio://img/${encodeURIComponent(imageKey)}?size=preview`;
}

export function coverShot(
  work: PortfolioSnapshotWork,
  master: PortfolioMaster,
  excludedShotsSet?: ReadonlySet<string>,
) {
  const excluded = excludedShotsSet ?? new Set(master.excludedShots);
  const shown = work.shots.filter((s) => !excluded.has(s.id));
  return shown.find((s) => s.isCover) ?? shown[0] ?? null;
}

export function isWorkExcluded(master: PortfolioMaster, workId: string): boolean {
  return master.excludedWorks?.includes(workId) ?? false;
}

export function withWorksExcluded(
  master: PortfolioMaster,
  workIds: readonly string[],
  excluded: boolean,
): PortfolioMaster {
  const current = master.excludedWorks ?? [];
  if (workIds.length === 0) {
    return master.excludedWorks === undefined ? { ...master, excludedWorks: [] } : master;
  }
  const target = new Set(workIds);
  const remaining = current.filter((id) => !target.has(id));
  const next = excluded ? [...remaining, ...unique(workIds)] : remaining;
  return { ...master, excludedWorks: next };
}

export function unmatchedShotIds(
  shotIds: readonly string[],
  works: readonly PortfolioSnapshotWork[],
): string[] {
  if (shotIds.length === 0) return [];
  const known = new Set(works.flatMap((w) => w.shots.map((s) => s.id)));
  return unique(shotIds).filter((id) => !known.has(id));
}
