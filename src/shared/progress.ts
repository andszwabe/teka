import type { ImportCopyProgress } from './import-session';

export type ProbeStage = 'extracting' | 'scanning' | 'metadata' | 'grouping';

/** One long process's progress: probe, copy, planning or committing. `total: 0` is indeterminate. */
export interface TaskProgress {
  task: 'probe' | 'copy' | 'plan' | 'commit';
  stage?: ProbeStage | string;
  done: number;
  total: number;
  label?: string;
  finished?: boolean;
  indeterminate?: boolean;
}

export type TaskProgressSink = (progress: TaskProgress) => void;

/** 0–100, integer, clamped. A zero total is indeterminate: never a division by zero. */
export const percentOf = (p: TaskProgress): number => {
  if (p.indeterminate || p.total <= 0) return 0;
  const percent = Math.round((p.done / p.total) * 100);
  return Math.min(100, Math.max(0, percent));
};

/**
 * The shared throttle: every item for a few dozen operations, at most every 50 ms beyond that.
 * The final update is never throttled, so the bar always reaches the end.
 */
export interface TaskProgressEmitter {
  tick(done: number, label?: string): void;
  finish(done?: number, label?: string): void;
}

export function createTaskProgressEmitter(
  task: TaskProgress['task'],
  total: number,
  onProgress?: TaskProgressSink,
  now: () => number = () => Date.now(),
): TaskProgressEmitter {
  const everyItem = total <= 50;
  let lastEmittedAt = now();
  let lastDone = -1;

  const emit = (done: number, finished: boolean, label?: string): void => {
    if (!onProgress || done < lastDone) return;
    lastDone = done;
    onProgress({ task, done, total, ...(label ? { label } : {}), finished });
  };

  return {
    tick(done: number, label?: string): void {
      if (!onProgress || done < lastDone) return;
      const at = now();
      if (!everyItem && at - lastEmittedAt < 50) return;
      lastEmittedAt = at;
      emit(done, false, label);
    },
    finish(done: number = total, label?: string): void {
      const target = Math.min(Math.max(done, 0), total);
      emit(Math.min(total, Math.max(lastDone, target)), true, label);
    },
  };
}

/** The copy stream's own phases, carried into the one progress contract. */
export function copyProgressToTask(progress: ImportCopyProgress | null): TaskProgress {
  if (!progress) {
    return { task: 'copy', stage: 'preparing', done: 0, total: 0, label: 'Preparing delivery…' };
  }
  if (progress.phase === 'preparing') {
    return {
      task: 'copy',
      stage: 'preparing',
      done: progress.done,
      total: progress.total,
      label: progress.label ?? 'Preparing delivery…',
    };
  }
  if (progress.phase === 'reading') {
    return {
      task: 'copy',
      stage: 'reading',
      done: progress.done,
      total: progress.total,
      label: progress.label ?? 'Reading delivery metadata…',
    };
  }
  if (progress.phase === 'verifying') {
    return {
      task: 'copy',
      stage: 'verifying',
      done: progress.done,
      total: progress.total,
      label: progress.label ?? 'Verifying the copies',
    };
  }
  if (progress.phase === 'matching') {
    return {
      task: 'copy',
      stage: 'matching',
      done: progress.done,
      total: progress.total,
      label: progress.label ?? 'Matching the originals',
    };
  }
  return {
    task: 'copy',
    stage: 'copying',
    done: progress.done,
    total: progress.total,
    label: progress.label ?? 'Copying the delivery',
  };
}
