/**
 * What the website kit shows and in which order. Reads Master only: Versions belong to Portfolio,
 * so hiding or reordering anything in one never changes the website. Never writes to the vault.
 */
import {
  filterSnapshotExcludedWorks,
  filterSnapshotVisibleShots,
  resolveMasterOrder,
} from '../portfolio/resolve';
import { loadMaster } from '../portfolio/store';
import type { ShotId, ShotIdentityRef, Snapshot, WorkId } from '../portfolio/types';

export interface WebsiteSelection {
  excludedShots: ShotId[];
  excludedWorks: WorkId[];
  /** Master's work order. Works it does not list follow in the snapshot's own order. */
  order: WorkId[];
  shotRefs?: Record<ShotId, ShotIdentityRef>;
}

/** A vault without Portfolio files leaves nothing out. A damaged Master file throws. */
export function resolveWebsiteSelection(vaultRoot: string): WebsiteSelection {
  const master = loadMaster(vaultRoot, { createIfMissing: false })?.data;
  return {
    excludedShots: [...(master?.excludedShots ?? [])],
    excludedWorks: [...(master?.excludedWorks ?? [])],
    order: [...(master?.order ?? [])],
    ...(master?.shotRefs ? { shotRefs: master.shotRefs } : {}),
  };
}

/**
 * Removes what Master leaves out, and works with no photo left to show, then puts the works in
 * Master order. Photos keep the order the snapshot gave them.
 */
export function applyWebsiteSelection(snapshot: Snapshot, selection: WebsiteSelection): Snapshot {
  const visible = filterSnapshotVisibleShots(snapshot, selection.excludedShots);
  const kept = filterSnapshotExcludedWorks(visible, [
    ...selection.excludedWorks,
    ...visible.works.filter((work) => work.shots.length === 0).map((work) => work.id),
  ]);

  const workById = new Map(kept.works.map((work) => [work.id, work]));
  const order = resolveMasterOrder(selection.order, [...workById.keys()]);
  const position = new Map(order.map((id, index) => [id, index]));
  return {
    ...kept,
    works: order.map((id) => workById.get(id)!),
    projects: kept.projects.map((project) => ({
      ...project,
      workIds: [...project.workIds].sort((a, b) => position.get(a)! - position.get(b)!),
    })),
  };
}
