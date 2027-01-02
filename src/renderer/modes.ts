import React from 'react';
import type {
  MetadataHistoryResult,
  MetadataSaveCommandInput,
  NavigationLocation,
} from '../shared/history';
import type { ArchiveSummary } from '../shared/types';
import type { DraftStore } from './lib/draft-store';
import type { IntroDraft } from './portfolio/master/intro-draft';
import type { VersionNameDraft } from './portfolio/version/name-draft';
import { PortfolioShell } from './portfolio/shell/PortfolioShell';

export type ModeId = string;

export interface ModeRenderContext {
  summary: ArchiveSummary | null;
  activeVaultRawPath: string | null;
  /** The own vault's id, which stays the same when its folder moves. */
  activeVaultId?: string | null;
  vaultLinked: boolean;
  /** Portfolio introduction text not saved yet, and the vault it belongs to. */
  introDrafts?: DraftStore<IntroDraft>;
  introDraftKey?: string;
  /** Portfolio version names not saved yet; `introDraftKey` and the version id name each one. */
  versionNameDrafts?: DraftStore<VersionNameDraft>;
  setMode: (modeId: ModeId) => void;
  openArtworkInBrowse: (invNo: string) => void;
  modeState: Record<string, unknown>;
  setModeState: (updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  /** TEKA's accent colour, so previews that follow it are drawn again when it changes. */
  vaultAccent?: string | null;
  /** Changes whenever saved data or the vault contents change; views read again when it does. */
  dataRevision?: string;
  /** The app's own metadata save and Undo, so every view stays current. */
  saveMetadata?: (
    input: MetadataSaveCommandInput,
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>>;
  undoMetadataSave?: () => Promise<MetadataHistoryResult<{ txId: string }> | null>;
  /** Opens an own vault or a linked artist archive, by the vault's own id. */
  openArtistVault?: (vaultId: string) => void;
}

export interface ModeDefinition {
  readonly id: ModeId;
  readonly label: string;
  /** Single lowercase key bound to Ctrl/Cmd+<shortcut>. */
  readonly shortcut: string;
  /**
   * Optional view component for extension modes such as Portfolio.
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

export const PORTFOLIO_MODE: ModeDefinition = {
  id: 'portfolio',
  label: 'Portfolio',
  shortcut: 'p',
  component: PortfolioShell,
  requiresLinkedVault: true,
  unlinkedMessage: 'Portfolio is available again when the vault folder is back.',
};

/**
 * Registered by the app only for a curator looking at a vault of their own. The app supplies the
 * component, which needs its drafts.
 */
export const EXHIBITIONS_MODE: Omit<ModeDefinition, 'component'> = {
  id: 'exhibitions',
  label: 'Exhibitions',
  shortcut: 'g',
  requiresLinkedVault: true,
  unlinkedMessage: 'Exhibitions are available again when the vault folder is back.',
};

/** A gallerist's areas in their own vault. The app supplies the component, which needs its drafts. */
export const GALLERY_MODE: Omit<ModeDefinition, 'component'> = {
  id: 'gallery',
  label: 'Gallery',
  shortcut: 'l',
  requiresLinkedVault: true,
  unlinkedMessage: 'Gallery is available again when the vault folder is back.',
};

/**
 * Default registered modes shown in the centred top-bar mode switcher. Adding a mode here (or with
 * `registerMode(...)`) adds its top-bar button, `Ctrl/Cmd+<shortcut>`, its line in
 * `ShortcutsDialog`, and renders its component inside `App.tsx`.
 */
export const DEFAULT_MODES: readonly ModeDefinition[] = [IMPORT_MODE, BROWSE_MODE, PORTFOLIO_MODE];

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
