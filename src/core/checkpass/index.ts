/**
 * P-5 / R-17 — the check pass. Replace eager refresh-everything calls with dirty marks that are
 * drained at defined points, so one save performs one bounded piece of work instead of N full
 * rebuilds, and the archive's own writes never trigger a redundant rescan.
 *
 * The three refresh policies encoded by the kinds (stated in the review, applied as slices land):
 * - `on-write`: covers and flags — rebuilt when the write commits (drain at the end of a mutation).
 * - `on-read`: counts — recomputed when a reader asks and the mark is pending.
 * - `eventually`: thumbnails and hashes — background work, never on the save's critical path.
 */

export type DirtyKind = 'file' | 'shot' | 'artwork' | 'event' | 'archive';

export interface DirtyMark {
  kind: DirtyKind;
  key: string;
  /**
   * The mutation epoch at mark time. A mark raised before the CURRENT epoch is stale: the mutation
   * that bumped the epoch already refreshed the state the mark describes. Stale marks are dropped at
   * DRAIN time — not at event time — because only the drain knows which epoch the refresh actually
   * covered (a watcher event can arrive after the depth counter returns to zero, still inside the
   * debounce window, describing a change the mutation itself made).
   */
  epoch: number;
  /**
   * True when the mark was raised while one of the app's own mutations was in flight — the change it
   * describes is our own write. Judged at drain time, when the mutation has finished and refreshed
   * the state; never filtered at event time, where the depth counter can lie by a debounce window.
   */
  self: boolean;
}

export type DrainHandler = (fresh: DirtyMark[]) => Promise<void> | void;

export class CheckPass {
  private marks: DirtyMark[] = [];
  private epoch = 1;
  private inFlight = 0;
  private drainedTimes = 0;
  private dropped = 0;
  private draining = false;

  constructor(private readonly drainFn: DrainHandler) {}

  currentEpoch(): number {
    return this.epoch;
  }

  /** Call when one of the app's own mutations begins. Bumps the epoch so marks raised before it go stale. */
  beginMutation(): number {
    this.inFlight += 1;
    this.epoch += 1;
    return this.epoch;
  }

  /** Call when the mutation fully ends (its refreshes done), just before the final drain. */
  endMutation(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  mutationInFlight(): boolean {
    return this.inFlight > 0;
  }

  markDirty(kind: DirtyKind, key: string): void {
    this.marks.push({ kind, key, epoch: this.epoch, self: this.inFlight > 0 });
  }

  pendingCount(): number {
    return this.marks.length;
  }

  droppedCount(): number {
    return this.dropped;
  }

  timesDrained(): number {
    return this.drainedTimes;
  }

  /** Split pending marks: keep the fresh ones, count the stale/self ones, clear everything. */
  take(): { fresh: DirtyMark[]; dropped: number } {
    const fresh = this.marks.filter((m) => m.epoch === this.epoch && !m.self);
    const dropped = this.marks.length - fresh.length;
    this.dropped += dropped;
    this.marks = [];
    return { fresh, dropped };
  }

  /** One drain per burst; reentrant drains are no-ops; the marks are taken even on failure. */
  async drain(): Promise<void> {
    if (this.draining) return;
    const { fresh } = this.take();
    if (fresh.length === 0) return;
    this.draining = true;
    this.drainedTimes += 1;
    try {
      await this.drainFn(fresh);
    } finally {
      this.draining = false;
    }
  }
}
