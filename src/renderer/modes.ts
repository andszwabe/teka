import React from 'react';
import type { NavigationLocation } from '../shared/history';
import type { ArchiveSummary } from '../shared/types';

export type ModeId = string;

export interface ModeRenderContext {
  summary: ArchiveSummary | null;
  activeVaultRawPath: string | null;
  vaultLinked: boolean;
  setMode: (modeId: ModeId) => void;
  openArtworkInBrowse: (invNo: string) => void;
  modeState: Record<string, unknown>;
  setModeState: (updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
}

export interface ModeDefinition {
  readonly id: ModeId;
  readonly label: string;
  /** Single lowercase key bound to Ctrl/Cmd+<shortcut>. */
  readonly shortcut: string;
  /**
   * Optional view component for extension modes (e.g. Portfolio in U1).
   * Built-in `browse` and `ingest` modes use the shell panes inside `App.tsx`.
   */
  readonly component?: React.ComponentType<ModeRenderContext>;
  readonly requiresLinkedVault?: boolean;
  readonly unlinkedMessage?: string;
  /** When true, Ctrl/Cmd+<shortcut> does nothing while focus is in a rich-text editor. */
  readonly ignoreInRichText?: boolean;
}

export interface ViewState {
  activeMode: ModeId;
  browseLocation: NavigationLocation;
  modeState: Record<ModeId, Record<string, unknown>>;
}

/** Reserved mode shortcuts that stay inactive until their mode is registered. */
export const RESERVED_MODE_SHORTCUTS = ['p'] as const;

export const IMPORT_MODE: ModeDefinition = {
  id: 'ingest',
  label: 'Import',
  shortcut: 'i',
  requiresLinkedVault: true,
  unlinkedMessage: 'Import is available again when the vault folder is back.',
};

export const BROWSE_MODE: ModeDefinition = {
  id: 'browse',
  label: 'Browse',
  shortcut: 'b',
  ignoreInRichText: true,
};

/**
 * Default registered modes shown in the centred top-bar mode switcher.
 *
 * // U1 plug-in point:
 * To enable Portfolio mode, append:
 *   `{ id: 'portfolio', label: 'Portfolio', shortcut: 'p', component: PortfolioShell }`
 * to `DEFAULT_MODES` (or call `registerMode(...)`). That single registration automatically
 * adds the centred top-bar button, enables `Ctrl/Cmd+P`, adds `Ctrl + P` -> `Portfolio`
 * in `ShortcutsDialog`, and renders `PortfolioShell` inside `App.tsx` with no changes to
 * `TopBar.tsx`, `ShortcutsDialog.tsx`, or shortcut listeners.
 */
export const DEFAULT_MODES: readonly ModeDefinition[] = [IMPORT_MODE, BROWSE_MODE];

export interface ModeRegistry {
  list(): readonly ModeDefinition[];
  get(id: ModeId): ModeDefinition | undefined;
  register(def: ModeDefinition): () => void;
  subscribe(listener: () => void): () => void;
}

export function createModeRegistry(
  initialModes: readonly ModeDefinition[] = DEFAULT_MODES,
): ModeRegistry {
  let modes: ModeDefinition[] = [...initialModes];
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    list() {
      return modes;
    },
    get(id: ModeId) {
      return modes.find((m) => m.id === id);
    },
    register(def: ModeDefinition) {
      const idx = modes.findIndex((m) => m.id === def.id);
      if (idx >= 0) {
        modes = [...modes.slice(0, idx), def, ...modes.slice(idx + 1)];
      } else {
        modes = [...modes, def];
      }
      notify();
      return () => {
        const removeIdx = modes.findIndex((m) => m.id === def.id && m === def);
        if (removeIdx < 0) return;
        modes = [...modes.slice(0, removeIdx), ...modes.slice(removeIdx + 1)];
        notify();
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const modeRegistry = createModeRegistry(DEFAULT_MODES);

export function getRegisteredModes(): readonly ModeDefinition[] {
  return modeRegistry.list();
}

export function getModeById(id: ModeId): ModeDefinition | undefined {
  return modeRegistry.get(id);
}

export function registerMode(def: ModeDefinition): () => void {
  return modeRegistry.register(def);
}

export function createInitialViewState(
  browseLocation: NavigationLocation,
  initialMode: ModeId = browseLocation.stage,
): ViewState {
  return {
    activeMode: initialMode,
    browseLocation,
    modeState: {},
  };
}

export interface ModeShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  needsFirstRunIdentity: boolean;
  modalOpen: boolean;
  richTextFocus?: boolean;
}

export function resolveModeShortcutAction(
  input: ModeShortcutInput,
  modes: readonly ModeDefinition[] = modeRegistry.list(),
): ModeId | null {
  if (!(input.metaKey || input.ctrlKey) || input.altKey || input.shiftKey) return null;
  if (input.needsFirstRunIdentity || input.modalOpen) return null;
  const keyLower = input.key.toLowerCase();
  const mode = modes.find((m) => m.shortcut.toLowerCase() === keyLower);
  if (!mode) return null;
  if (mode.ignoreInRichText && input.richTextFocus) return null;
  return mode.id;
}

export interface ModeContextValue {
  activeMode: ModeId;
  modes: readonly ModeDefinition[];
  viewState: ViewState;
  setMode: (modeId: ModeId) => void;
  goHome: () => Promise<boolean>;
}

export const ModeContext = React.createContext<ModeContextValue | null>(null);

export function useModeContext(): ModeContextValue | null {
  return React.useContext(ModeContext);
}
