import { describe, expect, it } from 'vitest';
import { CheckPass } from '../../src/core/checkpass';

/**
 * R-17 / P-5: the check pass replaces eager refreshes with dirty marks drained at defined points.
 * Core properties: coalescing (N marks, one drain), epoch semantics (a mark raised before the current
 * epoch is stale — a mutation that already refreshed state covers it — and it is dropped at DRAIN
 * time, not at event time), and reentrancy (drain inside drain is a no-op).
 */
describe('CheckPass', () => {
  it('marks coalesce into one drain', async () => {
    let drains = 0;
    const checkPass = new CheckPass(async () => {
      drains += 1;
    });
    checkPass.markDirty('shot', 'a');
    checkPass.markDirty('shot', 'b');
    checkPass.markDirty('artwork', 'AO123');
    await checkPass.drain();
    expect(drains).toBe(1);
    expect(checkPass.pendingCount()).toBe(0);
  });

  it('a drain with no pending marks does not call the handler', async () => {
    let drains = 0;
    const checkPass = new CheckPass(async () => {
      drains += 1;
    });
    await checkPass.drain();
    expect(drains).toBe(0);
  });

  it('marks raised before the epoch bump are dropped at drain time', async () => {
    let drainedKeys: string[] = [];
    const checkPass = new CheckPass(async (marks) => {
      drainedKeys = marks.map((m) => m.key);
    });

    // A self-write: the mark is raised while one of the app's own mutations is in flight...
    checkPass.beginMutation();
    checkPass.markDirty('archive', '/vault/2026');
    // ...and judged only at drain time, after the mutation ended and refreshed the state.
    checkPass.endMutation();
    await checkPass.drain();
    expect(drainedKeys).toEqual([]);
    expect(checkPass.droppedCount()).toBe(1);
  });

  it('marks raised after the epoch bump are drained', async () => {
    let drainedKeys: string[] = [];
    const checkPass = new CheckPass(async (marks) => {
      drainedKeys = marks.map((m) => m.key);
    });
    // An external change: no mutation in flight — the mark is fresh and gets drained.
    checkPass.markDirty('archive', '/vault/2026');
    await checkPass.drain();
    expect(drainedKeys).toEqual(['/vault/2026']);
  });

  it('a drain running inside a drain does not recurse', async () => {
    let drains = 0;
    const checkPass = new CheckPass(async () => {
      drains += 1;
      if (drains < 3) await checkPass.drain();
    });
    checkPass.markDirty('file', 'f1');
    await checkPass.drain();
    expect(drains).toBe(1);
  });

  it('a failed drain clears the marks (they were taken) and the next drain works', async () => {
    let fail = true;
    let drains = 0;
    const checkPass = new CheckPass(async () => {
      drains += 1;
      if (fail) throw new Error('drain failed');
    });
    checkPass.markDirty('shot', 'a');
    await expect(checkPass.drain()).rejects.toThrow('drain failed');
    expect(checkPass.pendingCount()).toBe(0);
    fail = false;
    checkPass.markDirty('shot', 'b');
    await checkPass.drain();
    expect(drains).toBe(2);
  });
});
