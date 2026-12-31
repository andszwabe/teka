import type { NavigationLocation, NavigationStatus } from '../../shared/history';

/**
 * The pure navigation state machine (P4 §2.2 / A1).
 *
 * This module is deliberately inert: it owns past/present/future locations and nothing else. It
 * has no filesystem access, no service callbacks and no Electron imports. Back/forward only move
 * the stack; they never mutate archive data.
 */

/** An injectable timer surface so tests can drive the 800 ms debounce deterministically. */
export interface NavigationClock {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface NavigationCommitOptions {
  /**
   * A continuous edit key (for example `search`). Commits with a key never push: they become a
   * pending entry that replaces the present entry when the idle timer expires or `flush()` runs.
   */
  coalesceKey?: string;
}

export interface NavigationHistoryOptions {
  clock?: NavigationClock;
  coalesceDelayMs?: number;
}

export const DEFAULT_COALESCE_DELAY_MS = 800;

const defaultClock: NavigationClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep equality: object key order is ignored, array order is retained. */
function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((value, index) => valuesEqual(value, right[index]));
  }

  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) && valuesEqual(left[key], right[key]),
    );
  }

  return false;
}

function cloneLocation(location: NavigationLocation): NavigationLocation {
  const isLegacyFolders = (location.viewMode as string) === 'folders';
  return {
    stage: location.stage,
    viewMode: isLegacyFolders ? 'artworks' : location.viewMode,
    selection: {
      ...location.selection,
      folderPathNfc: isLegacyFolders ? null : location.selection.folderPathNfc,
      shotKeys: [...location.selection.shotKeys],
    },
    filters: {
      ...location.filters,
      artwork: { ...location.filters.artwork },
      event: { ...location.filters.event },
      venue: { ...location.filters.venue },
      person: { ...location.filters.person },
    },
  };
}

/**
 * A1: closing the loupe on an otherwise unchanged location replaces the current entry instead of
 * pushing. Opening the loupe on an otherwise unchanged location is a normal push.
 */
function isLoupeCloseOnly(previous: NavigationLocation, next: NavigationLocation): boolean {
  if (previous.selection.loupeShotKey === null) return false;
  if (next.selection.loupeShotKey !== null) return false;
  return valuesEqual(
    { ...previous, selection: { ...previous.selection, loupeShotKey: null } },
    next,
  );
}

export class NavigationHistory {
  private readonly clock: NavigationClock;

  private readonly coalesceDelayMs: number;

  private past: NavigationLocation[] = [];

  private present: NavigationLocation | null = null;

  private future: NavigationLocation[] = [];

  private pending: { key: string; location: NavigationLocation } | null = null;

  private pendingTimer: unknown = undefined;

  constructor(options: NavigationHistoryOptions = {}) {
    this.clock = options.clock ?? defaultClock;
    this.coalesceDelayMs = options.coalesceDelayMs ?? DEFAULT_COALESCE_DELAY_MS;
  }

  /** Commits a location. The first commit becomes the present entry with empty stacks. */
  commit(location: NavigationLocation, options: NavigationCommitOptions = {}): boolean {
    const coalesceKey = options.coalesceKey;

    if (coalesceKey !== undefined) {
      if (this.pending !== null && this.pending.key !== coalesceKey) this.flush();
      this.pending = { key: coalesceKey, location: cloneLocation(location) };
      this.schedulePending();
      return true;
    }

    this.flush();
    const next = cloneLocation(location);

    if (this.present !== null && valuesEqual(this.present, next)) return false;

    if (this.present !== null && isLoupeCloseOnly(this.present, next)) {
      this.present = next;
      return true;
    }

    if (this.present !== null) this.past.push(this.present);
    this.present = next;
    this.future = [];
    return true;
  }

  /**
   * Moves to the previous entry. Refused as a no-op when the past is empty; a pending coalesced
   * entry is applied first so the user never loses their typed filter.
   */
  back(): boolean {
    this.flush();
    if (this.present === null || this.past.length === 0) return false;

    const previous = this.past.pop();
    if (previous === undefined) return false;

    this.future.unshift(this.present);
    this.present = previous;
    return true;
  }

  /** Moves to the next entry. Refused as a no-op when the future is empty. */
  forward(): boolean {
    this.flush();
    if (this.present === null || this.future.length === 0) return false;

    const next = this.future.shift();
    if (next === undefined) return false;

    this.past.push(this.present);
    this.present = next;
    return true;
  }

  /** Applies a pending coalesced entry immediately. Returns whether the present entry changed. */
  flush(): boolean {
    this.clearPendingTimer();
    const pending = this.pending;
    this.pending = null;
    if (pending === null) return false;

    if (this.present !== null && valuesEqual(this.present, pending.location)) return false;

    this.present = pending.location;
    return true;
  }

  /** Discards both stack directions and the pending entry; `location` becomes present. */
  reset(location: NavigationLocation): void {
    this.clearPendingTimer();
    this.pending = null;
    this.past = [];
    this.future = [];
    this.present = cloneLocation(location);
  }

  status(): NavigationStatus {
    return {
      present: this.present === null ? null : cloneLocation(this.present),
      canBack: this.past.length > 0,
      canForward: this.future.length > 0,
      pendingCoalesced: this.pending !== null,
    };
  }

  private schedulePending(): void {
    this.clearPendingTimer();
    this.pendingTimer = this.clock.setTimeout(() => {
      this.pendingTimer = undefined;
      this.flush();
    }, this.coalesceDelayMs);
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer === undefined) return;
    this.clock.clearTimeout(this.pendingTimer);
    this.pendingTimer = undefined;
  }
}
