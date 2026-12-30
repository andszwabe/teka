import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  AppSettings,
  AppStage,
  ArchiveSummary,
  ArtistProfile,
  UserProfile,
  VaultState,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXPECTED_DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';

interface QueryableDoc {
  querySelector: (selector: string) => unknown;
}

interface StageShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  preventDefault: () => void;
}

interface StageShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: StageShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: StageShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

interface StageShortcutListenerOptions {
  getNeedsFirstRunIdentity: () => boolean;
  getModalOpen: () => boolean;
  onSelectStage: (stage: AppStage) => void;
  doc?: QueryableDoc | null;
}

interface SearchShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  shortcutsDisabled: boolean;
  dialogOpen: boolean;
}

interface SearchShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  preventDefault: () => void;
}

interface SearchShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: SearchShortcutKeyboardEventLike) => void,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: SearchShortcutKeyboardEventLike) => void,
  ) => void;
}

interface SearchShortcutListenerOptions {
  getStage: () => AppStage;
  onStageChange: (stage: AppStage) => void;
  focusSearch: () => void;
  getShortcutsDisabled: () => boolean;
  doc?: QueryableDoc | null;
  scheduleFocus?: (fn: () => void) => void;
}

interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettings;
  prefsPath?: string;
}

interface AppInitialState {
  summary?: ArchiveSummary | null;
  vaultState?: VaultState;
  userProfile?: UserProfile;
  vaultIdentityStatus?: VaultIdentityStatus | null;
  stage?: AppStage;
  showSettings?: boolean;
  settingsInitialData?: SettingsDrawerInitialData;
}

interface AppModule {
  App: React.FC<{ initialState?: AppInitialState }>;
  attachStageShortcutListener: (
    win: StageShortcutWindowLike | null | undefined,
    options: StageShortcutListenerOptions,
  ) => () => void;
}

interface TopBarModule {
  hasOpenDialog: (doc?: QueryableDoc | null) => boolean;
  shouldTriggerSearchShortcut: (input: SearchShortcutInput) => boolean;
  attachSearchShortcutListener: (
    win: SearchShortcutWindowLike | null | undefined,
    options: SearchShortcutListenerOptions,
  ) => () => void;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio-vault',
    archiveHash: 'hash-studio-1',
    totalFiles: 0,
    totalStacks: 0,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: [],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeVaultState(): VaultState {
  return {
    vaults: [
      {
        id: 'vault-1',
        path: '/vaults/studio-vault',
        label: 'Studio Vault',
        artistName: 'Katarzyna Kobro',
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeSettingsInitialData(userProfile: UserProfile): SettingsDrawerInitialData {
  return {
    userProfile,
    profile: {
      artistName: 'Katarzyna Kobro',
      defaultMedium: '',
      defaultMedia: [],
      defaultTypes: [],
      defaultCreditTemplate: '© {artist}',
      defaultCopyright: '',
      defaultCity: '',
      defaultCountry: '',
    },
    settings: {
      artworkFilenameTemplate: '',
      exhibitionFilenameTemplate: '',
      folderStructurePreset: 'default_yy',
      showStackIndicators: true,
      jpegLongEdge: 2400,
      enableTpdfDither: true,
      gridColumns: 4,
      exportPacks: [],
      requiredFields: ['title', 'year'],
    },
    prefsPath: '/home/test/.config/teka/preferences.json',
  };
}

function getAttr(tag: string, attrName: string): string | null {
  const match = tag.match(new RegExp(`\\b${attrName}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

function createKeyboardEvent(
  overrides: Partial<StageShortcutKeyboardEventLike> & { key: string },
): StageShortcutKeyboardEventLike & { preventDefault: ReturnType<typeof vi.fn<() => void>> } {
  return {
    key: overrides.key,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    preventDefault: vi.fn<() => void>(),
  };
}

function createFakeStageWindow() {
  const listeners: Array<{
    listener: (e: StageShortcutKeyboardEventLike) => void;
    capture: boolean | undefined;
  }> = [];
  const win: StageShortcutWindowLike = {
    addEventListener: vi.fn((type, listener, options) => {
      if (type === 'keydown') {
        listeners.push({ listener, capture: options });
      }
    }),
    removeEventListener: vi.fn((type, listener, options) => {
      if (type === 'keydown') {
        const idx = listeners.findIndex(
          (entry) => entry.listener === listener && entry.capture === options,
        );
        if (idx >= 0) {
          listeners.splice(idx, 1);
        }
      }
    }),
  };
  return {
    win,
    listeners,
    dispatchKeydown(e: StageShortcutKeyboardEventLike) {
      for (const entry of [...listeners]) {
        entry.listener(e);
      }
    },
  };
}

function createFakeSearchWindow() {
  const listeners: Array<(e: SearchShortcutKeyboardEventLike) => void> = [];
  const win: SearchShortcutWindowLike = {
    addEventListener: vi.fn((type, listener) => {
      if (type === 'keydown') {
        listeners.push(listener);
      }
    }),
    removeEventListener: vi.fn((type, listener) => {
      if (type === 'keydown') {
        const idx = listeners.indexOf(listener);
        if (idx >= 0) {
          listeners.splice(idx, 1);
        }
      }
    }),
  };
  return {
    win,
    listeners,
    dispatchKeydown(e: SearchShortcutKeyboardEventLike) {
      for (const listener of [...listeners]) {
        listener(e);
      }
    },
  };
}

describe('Global shortcuts modal & first-run guard', () => {
  let server: ViteDevServer;
  let appMod: AppModule;
  let topBarMod: TopBarModule;
  const globalWithWindow = globalThis as unknown as { window?: unknown };
  const hadOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = globalWithWindow.window;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
  });

  afterEach(() => {
    if (hadOwnWindow) {
      globalWithWindow.window = originalWindow;
    } else {
      delete globalWithWindow.window;
    }
  });

  afterAll(async () => {
    await server?.close();
  });

  function renderApp(initialState: AppInitialState): string {
    globalWithWindow.window = { teka: {} };
    return renderToStaticMarkup(React.createElement(appMod.App, { initialState }));
  }

  describe('hasOpenDialog', () => {
    it('returns false for null document or when querySelector returns null', () => {
      expect(topBarMod.hasOpenDialog(null)).toBe(false);

      const querySelector = vi.fn(() => null);
      expect(topBarMod.hasOpenDialog({ querySelector })).toBe(false);
      expect(querySelector).toHaveBeenCalledWith(EXPECTED_DIALOG_SELECTOR);
    });

    it('returns true when querySelector matches an open dialog or modal', () => {
      const querySelector = vi.fn(() => ({ role: 'dialog' }));
      expect(topBarMod.hasOpenDialog({ querySelector })).toBe(true);
      expect(querySelector).toHaveBeenCalledTimes(1);
      expect(querySelector).toHaveBeenCalledWith(EXPECTED_DIALOG_SELECTOR);
    });
  });

  describe('attachStageShortcutListener (Cmd/Ctrl+B/I/P)', () => {
    it('registers a capture-phase keydown listener and unregisters it on detach', () => {
      const fakeWin = createFakeStageWindow();
      const detach = appMod.attachStageShortcutListener(fakeWin.win, {
        getNeedsFirstRunIdentity: () => false,
        getModalOpen: () => false,
        onSelectStage: vi.fn(),
        doc: null,
      });

      expect(fakeWin.win.addEventListener).toHaveBeenCalledWith(
        'keydown',
        expect.any(Function),
        true,
      );
      expect(fakeWin.listeners).toHaveLength(1);
      expect(fakeWin.listeners[0].capture).toBe(true);
      const registeredListener = fakeWin.listeners[0].listener;

      detach();

      expect(fakeWin.win.removeEventListener).toHaveBeenCalledWith(
        'keydown',
        registeredListener,
        true,
      );
      expect(fakeWin.listeners).toHaveLength(0);
    });

    it('dispatches Ctrl+B, Cmd+I and Ctrl+P, leaves Ctrl+1/2/3 unused, and ignores modified/unrelated keys', () => {
      const fakeWin = createFakeStageWindow();
      const onSelectStage = vi.fn<(stage: AppStage) => void>();
      const detach = appMod.attachStageShortcutListener(fakeWin.win, {
        getNeedsFirstRunIdentity: () => false,
        getModalOpen: () => false,
        onSelectStage,
        doc: { querySelector: () => null },
      });

      const ctrlB = createKeyboardEvent({ key: 'b', ctrlKey: true });
      const ctrlP = createKeyboardEvent({ key: 'p', ctrlKey: true });
      const cmdI = createKeyboardEvent({ key: 'i', metaKey: true });

      fakeWin.dispatchKeydown(ctrlB);
      fakeWin.dispatchKeydown(ctrlP);
      fakeWin.dispatchKeydown(cmdI);

      expect(ctrlB.preventDefault).toHaveBeenCalledTimes(1);
      expect(ctrlP.preventDefault).toHaveBeenCalledTimes(1);
      expect(cmdI.preventDefault).toHaveBeenCalledTimes(1);
      expect(onSelectStage.mock.calls).toEqual([['browse'], ['portfolio'], ['ingest']]);

      onSelectStage.mockClear();
      const ignoredCombos = [
        createKeyboardEvent({ key: 'b', ctrlKey: true, altKey: true }),
        createKeyboardEvent({ key: 'i', metaKey: true, shiftKey: true }),
        createKeyboardEvent({ key: '1', ctrlKey: true }),
        createKeyboardEvent({ key: '2', ctrlKey: true }),
        createKeyboardEvent({ key: '3', metaKey: true }),
        createKeyboardEvent({ key: '4', ctrlKey: true }),
        createKeyboardEvent({ key: 'k', metaKey: true }),
        createKeyboardEvent({ key: 'a', ctrlKey: true }),
        createKeyboardEvent({ key: 'b' }),
      ];

      for (const evt of ignoredCombos) {
        fakeWin.dispatchKeydown(evt);
        expect(evt.preventDefault).not.toHaveBeenCalled();
      }
      expect(onSelectStage).not.toHaveBeenCalled();

      detach();
    });

    it('blocks Cmd/Ctrl+B/I/P when modalOpen, DOM dialog, or needsFirstRunIdentity is active, then re-enables and detaches cleanly', () => {
      const fakeWin = createFakeStageWindow();
      const onSelectStage = vi.fn<(stage: AppStage) => void>();
      let modalOpen = true;
      let dialogOpen = false;
      let needsFirstRunIdentity = false;

      const doc: QueryableDoc = {
        querySelector: vi.fn((selector: string) => {
          expect(selector).toBe(EXPECTED_DIALOG_SELECTOR);
          return dialogOpen ? { ariaModal: 'true' } : null;
        }),
      };

      const detach = appMod.attachStageShortcutListener(fakeWin.win, {
        getNeedsFirstRunIdentity: () => needsFirstRunIdentity,
        getModalOpen: () => modalOpen,
        onSelectStage,
        doc,
      });

      // 1. Blocked by getModalOpen() === true
      for (const evt of [
        createKeyboardEvent({ key: 'b', ctrlKey: true }),
        createKeyboardEvent({ key: 'p', metaKey: true }),
        createKeyboardEvent({ key: 'i', ctrlKey: true }),
      ]) {
        fakeWin.dispatchKeydown(evt);
        expect(evt.preventDefault).not.toHaveBeenCalled();
      }
      expect(onSelectStage).not.toHaveBeenCalled();

      // 2. Blocked by DOM dialog even when getModalOpen() === false
      modalOpen = false;
      dialogOpen = true;
      for (const evt of [
        createKeyboardEvent({ key: 'b', metaKey: true }),
        createKeyboardEvent({ key: 'p', ctrlKey: true }),
        createKeyboardEvent({ key: 'i', metaKey: true }),
      ]) {
        fakeWin.dispatchKeydown(evt);
        expect(evt.preventDefault).not.toHaveBeenCalled();
      }
      expect(onSelectStage).not.toHaveBeenCalled();

      // 3. Blocked by getNeedsFirstRunIdentity() === true with no DOM dialog
      dialogOpen = false;
      needsFirstRunIdentity = true;
      for (const evt of [
        createKeyboardEvent({ key: 'b', ctrlKey: true }),
        createKeyboardEvent({ key: 'p', metaKey: true }),
        createKeyboardEvent({ key: 'i', ctrlKey: true }),
      ]) {
        fakeWin.dispatchKeydown(evt);
        expect(evt.preventDefault).not.toHaveBeenCalled();
      }
      expect(onSelectStage).not.toHaveBeenCalled();

      // 4. Re-enables once all blockers clear
      needsFirstRunIdentity = false;
      const resumed = createKeyboardEvent({ key: 'i', ctrlKey: true });
      fakeWin.dispatchKeydown(resumed);
      expect(resumed.preventDefault).toHaveBeenCalledTimes(1);
      expect(onSelectStage).toHaveBeenCalledWith('ingest');

      // 5. Stops firing after detach()
      detach();
      onSelectStage.mockClear();
      const afterDetach = createKeyboardEvent({ key: 'b', metaKey: true });
      fakeWin.dispatchKeydown(afterDetach);
      expect(afterDetach.preventDefault).not.toHaveBeenCalled();
      expect(onSelectStage).not.toHaveBeenCalled();
    });
  });

  describe('attachSearchShortcutListener & shouldTriggerSearchShortcut (Cmd/Ctrl+K)', () => {
    it('evaluates shouldTriggerSearchShortcut accurately across modifiers, keys, and blockers', () => {
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'k',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          shortcutsDisabled: false,
          dialogOpen: false,
        }),
      ).toBe(true);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'K',
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
          shortcutsDisabled: false,
          dialogOpen: false,
        }),
      ).toBe(true);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'k',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
          shortcutsDisabled: false,
          dialogOpen: false,
        }),
      ).toBe(false);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'k',
          metaKey: false,
          ctrlKey: true,
          altKey: true,
          shiftKey: false,
          shortcutsDisabled: false,
          dialogOpen: false,
        }),
      ).toBe(false);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'f',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          shortcutsDisabled: false,
          dialogOpen: false,
        }),
      ).toBe(false);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'k',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          shortcutsDisabled: true,
          dialogOpen: false,
        }),
      ).toBe(false);
      expect(
        topBarMod.shouldTriggerSearchShortcut({
          key: 'k',
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
          shortcutsDisabled: false,
          dialogOpen: true,
        }),
      ).toBe(false);
    });

    it('registers keydown listener, triggers browse switch only when needed, schedules focus, and unregisters on detach', () => {
      const fakeWin = createFakeSearchWindow();
      let stage: AppStage = 'ingest';
      const onStageChange = vi.fn((nextStage: AppStage) => {
        stage = nextStage;
      });
      const focusSearch = vi.fn<() => void>();
      const scheduled: Array<() => void> = [];

      const detach = topBarMod.attachSearchShortcutListener(fakeWin.win, {
        getStage: () => stage,
        onStageChange,
        focusSearch,
        getShortcutsDisabled: () => false,
        doc: { querySelector: () => null },
        scheduleFocus: (fn) => {
          scheduled.push(fn);
        },
      });

      expect(fakeWin.win.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
      expect(fakeWin.listeners).toHaveLength(1);

      // Cmd+K from 'ingest' switches to 'browse' and schedules focus
      const cmdK = createKeyboardEvent({ key: 'k', metaKey: true });
      fakeWin.dispatchKeydown(cmdK);
      expect(cmdK.preventDefault).toHaveBeenCalledTimes(1);
      expect(onStageChange).toHaveBeenCalledTimes(1);
      expect(onStageChange).toHaveBeenCalledWith('browse');
      expect(focusSearch).not.toHaveBeenCalled();
      expect(scheduled).toHaveLength(1);

      scheduled.shift()?.();
      expect(focusSearch).toHaveBeenCalledTimes(1);

      // Ctrl+K (uppercase 'K') when already on 'browse' does not call onStageChange again
      onStageChange.mockClear();
      const ctrlUpperK = createKeyboardEvent({ key: 'K', ctrlKey: true });
      fakeWin.dispatchKeydown(ctrlUpperK);
      expect(ctrlUpperK.preventDefault).toHaveBeenCalledTimes(1);
      expect(onStageChange).not.toHaveBeenCalled();
      expect(scheduled).toHaveLength(1);
      scheduled.shift()?.();
      expect(focusSearch).toHaveBeenCalledTimes(2);

      // Ignores Cmd+Shift+K, Ctrl+Alt+K, and non-k keys
      for (const evt of [
        createKeyboardEvent({ key: 'k', metaKey: true, shiftKey: true }),
        createKeyboardEvent({ key: 'k', ctrlKey: true, altKey: true }),
        createKeyboardEvent({ key: '1', metaKey: true }),
      ]) {
        fakeWin.dispatchKeydown(evt);
        expect(evt.preventDefault).not.toHaveBeenCalled();
      }
      expect(scheduled).toHaveLength(0);
      expect(focusSearch).toHaveBeenCalledTimes(2);

      detach();
      expect(fakeWin.win.removeEventListener).toHaveBeenCalledTimes(1);
      expect(fakeWin.listeners).toHaveLength(0);
    });

    it('blocks Cmd/Ctrl+K on disabled/DOM dialog, cancels deferred focus if blocked before running, re-enables, and stops after detach', () => {
      const fakeWin = createFakeSearchWindow();
      const onStageChange = vi.fn<(stage: AppStage) => void>();
      const focusSearch = vi.fn<() => void>();
      let shortcutsDisabled = true;
      let dialogOpen = false;
      const scheduled: Array<() => void> = [];

      const doc: QueryableDoc = {
        querySelector: vi.fn((selector: string) => {
          expect(selector).toBe(EXPECTED_DIALOG_SELECTOR);
          return dialogOpen ? { role: 'dialog' } : null;
        }),
      };

      const detach = topBarMod.attachSearchShortcutListener(fakeWin.win, {
        getStage: () => 'ingest',
        onStageChange,
        focusSearch,
        getShortcutsDisabled: () => shortcutsDisabled,
        doc,
        scheduleFocus: (fn) => {
          scheduled.push(fn);
        },
      });

      // 1. Blocked when getShortcutsDisabled() is true
      const blockedByFlag = createKeyboardEvent({ key: 'k', metaKey: true });
      fakeWin.dispatchKeydown(blockedByFlag);
      expect(blockedByFlag.preventDefault).not.toHaveBeenCalled();
      expect(onStageChange).not.toHaveBeenCalled();
      expect(scheduled).toHaveLength(0);

      // 2. Blocked when getShortcutsDisabled() is false but DOM dialog is open
      shortcutsDisabled = false;
      dialogOpen = true;
      const blockedByDialog = createKeyboardEvent({ key: 'k', ctrlKey: true });
      fakeWin.dispatchKeydown(blockedByDialog);
      expect(blockedByDialog.preventDefault).not.toHaveBeenCalled();
      expect(onStageChange).not.toHaveBeenCalled();
      expect(scheduled).toHaveLength(0);

      // 3. Deferred focus is cancelled if DOM dialog opens before scheduled callback runs
      dialogOpen = false;
      const pendingDialogCase = createKeyboardEvent({ key: 'k', metaKey: true });
      fakeWin.dispatchKeydown(pendingDialogCase);
      expect(pendingDialogCase.preventDefault).toHaveBeenCalledTimes(1);
      expect(onStageChange).toHaveBeenCalledTimes(1);
      expect(scheduled).toHaveLength(1);

      dialogOpen = true;
      scheduled.shift()?.();
      expect(focusSearch).not.toHaveBeenCalled();

      // 4. Deferred focus is cancelled if getShortcutsDisabled() becomes true before scheduled callback runs
      dialogOpen = false;
      const pendingDisabledCase = createKeyboardEvent({ key: 'k', ctrlKey: true });
      fakeWin.dispatchKeydown(pendingDisabledCase);
      expect(pendingDisabledCase.preventDefault).toHaveBeenCalledTimes(1);
      expect(onStageChange).toHaveBeenCalledTimes(2);
      expect(scheduled).toHaveLength(1);

      shortcutsDisabled = true;
      scheduled.shift()?.();
      expect(focusSearch).not.toHaveBeenCalled();

      // 5. Re-enables dynamically once closed
      shortcutsDisabled = false;
      dialogOpen = false;
      const unblocked = createKeyboardEvent({ key: 'k', metaKey: true });
      fakeWin.dispatchKeydown(unblocked);
      expect(unblocked.preventDefault).toHaveBeenCalledTimes(1);
      expect(onStageChange).toHaveBeenCalledTimes(3);
      expect(scheduled).toHaveLength(1);
      scheduled.shift()?.();
      expect(focusSearch).toHaveBeenCalledTimes(1);

      // 6. Stops firing after detach()
      detach();
      const afterDetach = createKeyboardEvent({ key: 'k', ctrlKey: true });
      fakeWin.dispatchKeydown(afterDetach);
      expect(afterDetach.preventDefault).not.toHaveBeenCalled();
      expect(onStageChange).toHaveBeenCalledTimes(3);
      expect(focusSearch).toHaveBeenCalledTimes(1);
      expect(scheduled).toHaveLength(0);
    });
  });

  describe('App -> TopBar shortcutsDisabled wiring via renderToStaticMarkup', () => {
    it('omits data-shortcuts-disabled on <header> for a normal completed vault with no modal open', () => {
      const completedStatus: VaultIdentityStatus = {
        vaultRoot: '/vaults/studio-vault',
        hasVaultProfile: true,
        isEmptyVault: false,
        needsFirstRunIdentity: false,
        profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
      };

      const html = renderApp({
        summary: makeSummary(),
        vaultState: makeVaultState(),
        userProfile: completedStatus.profile,
        vaultIdentityStatus: completedStatus,
        stage: 'browse',
        showSettings: false,
      });

      const headerMatch = html.match(/<header\b[^>]*>/i);
      expect(headerMatch).not.toBeNull();
      expect(getAttr(headerMatch![0], 'data-shortcuts-disabled')).toBeNull();
      expect(html).not.toContain('data-testid="settings-modal"');
      expect(html).not.toContain('data-testid="first-run-identity-gate"');
    });

    it('sets data-shortcuts-disabled="true" on <header> and renders Settings dialog ARIA attributes when showSettings is true', () => {
      const completedStatus: VaultIdentityStatus = {
        vaultRoot: '/vaults/studio-vault',
        hasVaultProfile: true,
        isEmptyVault: false,
        needsFirstRunIdentity: false,
        profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
      };

      const html = renderApp({
        summary: makeSummary(),
        vaultState: makeVaultState(),
        userProfile: completedStatus.profile,
        vaultIdentityStatus: completedStatus,
        stage: 'browse',
        showSettings: true,
        settingsInitialData: makeSettingsInitialData(completedStatus.profile),
      });

      const headerMatch = html.match(/<header\b[^>]*>/i);
      expect(headerMatch).not.toBeNull();
      expect(getAttr(headerMatch![0], 'data-shortcuts-disabled')).toBe('true');

      const settingsModalMatch = html.match(
        /<form\b[^>]*data-testid="settings-modal"[^>]*>/i,
      );
      expect(settingsModalMatch).not.toBeNull();
      expect(getAttr(settingsModalMatch![0], 'role')).toBe('dialog');
      expect(getAttr(settingsModalMatch![0], 'aria-modal')).toBe('true');
    });

    it('sets data-shortcuts-disabled="true" on <header> while first-run-identity-gate is rendered', () => {
      const needsFirstRunStatus: VaultIdentityStatus = {
        vaultRoot: '/vaults/studio-vault',
        hasVaultProfile: false,
        isEmptyVault: true,
        needsFirstRunIdentity: true,
        profile: { displayName: '', role: 'artist' },
      };

      const html = renderApp({
        summary: makeSummary(),
        vaultState: makeVaultState(),
        userProfile: needsFirstRunStatus.profile,
        vaultIdentityStatus: needsFirstRunStatus,
        stage: 'browse',
      });

      expect(html).toContain('data-testid="first-run-identity-gate"');
      const headerMatch = html.match(/<header\b[^>]*>/i);
      expect(headerMatch).not.toBeNull();
      expect(getAttr(headerMatch![0], 'data-shortcuts-disabled')).toBe('true');
    });
  });
});
