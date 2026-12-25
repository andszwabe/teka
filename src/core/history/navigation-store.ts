import crypto from 'node:crypto';
import { resolveVaultHistoryStatePath } from '../db/paths';
import type {
  HistoryStoreError,
  NavigationLocation,
  NavigationStatus,
} from '../../shared/history';
import {
  NavigationHistory,
  type NavigationClock,
  type NavigationCommitOptions,
} from './navigation';

/**
 * Purely in-memory navigation adapter.
 *
 * Since D-148 moved the metadata journal and session history into local `ops.sqlite`,
 * `NavigationStore` never creates `<vault>/.teka/journal/`, never writes `history-state.json`,
 * and never reports corruption from legacy files or Drive conflict copies in the vault.
 */

export interface NavigationStoreOptions {
  /** The active history session id, supplied by the caller (derived from `ops.sqlite`). */
  historySessionId?: string | null;
  clock?: NavigationClock;
  coalesceDelayMs?: number;
  /** Injectable for deterministic session ids in tests. */
  now?: () => string;
  /** Injectable for deterministic session ids in tests. */
  mintHistorySessionId?: () => string;
}

export interface NavigationResetResult {
  historySessionId: string;
  /** Always false: the vault boundary mirror is no longer written (D-148). */
  mirrorWritten: boolean;
}

export class NavigationStore {
  readonly vaultRoot: string;

  /** Legacy vault mirror path retained only for reference; never read or written (D-148). */
  readonly mirrorPath: string;

  private readonly navigation: NavigationHistory;

  private readonly mintHistorySessionId: () => string;

  private activeHistorySessionId: string | null;

  constructor(vaultRoot: string, options: NavigationStoreOptions = {}) {
    this.vaultRoot = vaultRoot;
    this.mirrorPath = resolveVaultHistoryStatePath(vaultRoot);
    this.navigation = new NavigationHistory({
      clock: options.clock,
      coalesceDelayMs: options.coalesceDelayMs,
    });
    this.mintHistorySessionId = options.mintHistorySessionId ?? (() => crypto.randomUUID());
    this.activeHistorySessionId = options.historySessionId ?? null;
  }

  getHistorySessionId(): string | null {
    return this.activeHistorySessionId;
  }

  /** Always null: navigation is memory-only and legacy vault mirror files are ignored (D-148). */
  getCorruption(): HistoryStoreError | null {
    return null;
  }

  commit(location: NavigationLocation, options: NavigationCommitOptions = {}): boolean {
    return this.navigation.commit(location, options);
  }

  back(): boolean {
    return this.navigation.back();
  }

  forward(): boolean {
    return this.navigation.forward();
  }

  flush(): boolean {
    return this.navigation.flush();
  }

  status(): NavigationStatus {
    return this.navigation.status();
  }

  /** Clears navigation stacks and activates a new in-memory session id without touching disk. */
  reset(location: NavigationLocation): NavigationResetResult {
    const historySessionId = this.mintHistorySessionId();
    this.activeHistorySessionId = historySessionId;
    this.navigation.reset(location);
    return { historySessionId, mirrorWritten: false };
  }

  /** No-op retained for compatibility: session boundaries are stored in `ops.sqlite` (D-148). */
  recordSessionBoundary(_historySessionId: string, _previousSessionId: string | null): boolean {
    return false;
  }
}
