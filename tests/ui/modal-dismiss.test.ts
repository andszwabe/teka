import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  AppSettings,
  ArtistProfile,
  UserProfile,
  VaultState,
} from '../../src/shared/types';

interface FocusableElement {
  focus: (options?: { preventScroll?: boolean }) => void;
  isConnected?: boolean;
}

interface DocumentLike {
  activeElement: unknown;
  body: unknown;
  documentElement: unknown;
}

interface QueryableDocumentLike extends DocumentLike {
  querySelector: (selector: string) => unknown;
}

interface ModalKeyboardEventLike {
  key: string;
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation?: () => void;
}

interface ModalWindowLike {
  document?: { activeElement?: unknown } | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: ModalKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

interface BackdropDismissController {
  onMouseDown: (e: { target: unknown; currentTarget: unknown }) => void;
  onClick: (e: { target: unknown; currentTarget: unknown }) => void;
}

interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettings;
  prefsPath?: string;
}

interface SettingsDrawerModule {
  SettingsDrawer: React.FC<{
    onClose: () => void;
    onSettingsSaved: (settings: AppSettings) => void;
    onUserProfileSaved?: (profile: UserProfile) => void;
    vaultState: VaultState;
    onAddVault: () => void;
    onSwitchVault: (vaultId: string) => void;
    onUpdateVault: (
      vaultId: string,
      patch: { label?: string; artistName?: string | null },
    ) => Promise<void>;
    onRemoveVault: (vaultId: string) => Promise<void>;
    initialData?: SettingsDrawerInitialData;
    returnFocusTo?: FocusableElement | null;
  }>;
  captureReturnFocusTarget: (
    explicitTarget?: FocusableElement | null,
    doc?: DocumentLike | null,
  ) => FocusableElement | null;
  restoreFocusToElement: (target: FocusableElement | null | undefined) => boolean;
  attachModalEscapeListener: (
    win: ModalWindowLike | null | undefined,
    onDismiss: () => void,
  ) => () => void;
  createBackdropDismissController: (onDismiss: () => void) => BackdropDismissController;
}

interface AppModule {
  resolveSettingsTriggerElement: (doc: QueryableDocumentLike | null | undefined) => FocusableElement | null;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeVaultState(): VaultState {
  return {
    vaults: [
      {
        id: 'vault-1',
        path: '/vaults/artist-archive',
        label: 'Primary Vault',
        artistName: 'Anna Test',
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeInitialData(): SettingsDrawerInitialData {
  return {
    userProfile: {
      displayName: 'Galeria Test',
      role: 'artist',
    },
    profile: {
      artistName: 'Anna Test',
      defaultMedium: 'oil on canvas',
      defaultMedia: ['oil on canvas'],
      defaultTypes: ['painting'],
      defaultCreditTemplate: '© {artist}, courtesy of {venue}',
      defaultCopyright: '',
      defaultCity: 'Warsaw',
      defaultCountry: 'Poland',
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

describe('Settings modal window & dismiss behavior', () => {
  let server: ViteDevServer;
  let settingsDrawerMod: SettingsDrawerModule;
  let appMod: AppModule;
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
    settingsDrawerMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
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

  it('renders Settings as a centered ARIA modal dialog over the workspace without changing form contents', () => {
    globalWithWindow.window = {};
    const html = renderToStaticMarkup(
      React.createElement(settingsDrawerMod.SettingsDrawer, {
        onClose: () => {},
        onSettingsSaved: () => {},
        onUserProfileSaved: () => {},
        vaultState: makeVaultState(),
        onAddVault: () => {},
        onSwitchVault: () => {},
        onUpdateVault: async () => {},
        onRemoveVault: async () => {},
        initialData: makeInitialData(),
      }),
    );

    const backdropMatch = html.match(/<div\b[^>]*data-testid="settings-modal-backdrop"[^>]*>/i);
    expect(backdropMatch).not.toBeNull();
    const backdropClass = getAttr(backdropMatch![0], 'class') ?? '';
    expect(backdropClass).toContain('fixed');
    expect(backdropClass).toContain('inset-0');
    expect(backdropClass).toContain('flex');
    expect(backdropClass).toContain('items-center');
    expect(backdropClass).toContain('justify-center');
    expect(backdropClass).not.toContain('justify-end');

    const dialogMatch = html.match(/<form\b[^>]*data-testid="settings-modal"[^>]*>/i);
    expect(dialogMatch).not.toBeNull();
    expect(getAttr(dialogMatch![0], 'role')).toBe('dialog');
    expect(getAttr(dialogMatch![0], 'aria-modal')).toBe('true');
    expect(getAttr(dialogMatch![0], 'aria-labelledby')).toBe('settings-modal-title');
    expect(getAttr(dialogMatch![0], 'tabindex')).toBe('-1');

    const dialogClass = getAttr(dialogMatch![0], 'class') ?? '';
    expect(dialogClass).toContain('max-w-2xl');
    expect(dialogClass).toContain('max-h-[86vh]');
    expect(dialogClass).toContain('border');
    expect(dialogClass).not.toContain('h-full');
    expect(dialogClass).not.toContain('border-l');

    expect(html).toContain('<h2 id="settings-modal-title"');
    expect(html).toContain('Advanced Settings</h2>');
    expect(html).toContain('data-testid="settings-modal-close"');

    // Form contents stay intact inside the modal.
    expect(html).toContain('data-testid="settings-profile-section"');
    expect(html).toContain('data-testid="settings-vaults-section"');
    expect(html).toContain('data-testid="settings-required-fields"');
    expect(html).toContain('data-testid="settings-packs-section"');
    expect(html).toContain('data-testid="settings-session-root-section"');
    expect(html).toContain('data-testid="settings-diagnostics-section"');
    expect(html).toContain('Save Settings');
  });

  it('closes on Escape via capture-phase listener and returns focus to the opening control', () => {
    const listeners: Array<{
      type: string;
      fn: (e: ModalKeyboardEventLike) => void;
      capture: boolean | undefined;
    }> = [];
    const fakeWindow: ModalWindowLike = {
      addEventListener: (type, fn, options) => {
        listeners.push({ type, fn, capture: options });
      },
      removeEventListener: (type, fn, options) => {
        const idx = listeners.findIndex(
          (l) => l.type === type && l.fn === fn && l.capture === options,
        );
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };

    let focusCalls = 0;
    const opener: FocusableElement = {
      isConnected: true,
      focus: () => {
        focusCalls += 1;
      },
    };
    const captured = settingsDrawerMod.captureReturnFocusTarget(opener, null);
    let closeCalls = 0;
    const handleDismiss = () => {
      closeCalls += 1;
      settingsDrawerMod.restoreFocusToElement(captured);
    };

    const detach = settingsDrawerMod.attachModalEscapeListener(fakeWindow, handleDismiss);
    expect(listeners).toHaveLength(1);
    expect(listeners[0].type).toBe('keydown');
    expect(listeners[0].capture).toBe(true);

    // Non-Escape keys must not dismiss or stop propagation.
    for (const key of ['Enter', 'Tab', 'ArrowLeft', 'a']) {
      let prevented = false;
      let stopped = false;
      listeners[0].fn({
        key,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      });
      expect(prevented).toBe(false);
      expect(stopped).toBe(false);
    }
    expect(closeCalls).toBe(0);
    expect(focusCalls).toBe(0);

    // Escape closes and returns focus.
    let escPrevented = false;
    let escStopped = false;
    listeners[0].fn({
      key: 'Escape',
      preventDefault: () => {
        escPrevented = true;
      },
      stopPropagation: () => {
        escStopped = true;
      },
    });
    expect(escPrevented).toBe(true);
    expect(escStopped).toBe(true);
    expect(closeCalls).toBe(1);
    expect(focusCalls).toBe(1);

    // Cleanup removes the listener so subsequent Escape events do not fire onDismiss.
    detach();
    expect(listeners).toHaveLength(0);
  });

  it('blurs focused input on first Escape without closing, then dismisses modal on second Escape', () => {
    const listeners: Array<{
      type: string;
      fn: (e: ModalKeyboardEventLike) => void;
      capture: boolean | undefined;
    }> = [];
    const bodyEl = { tagName: 'BODY' };
    let blurCalls = 0;
    const textInput = {
      tagName: 'INPUT',
      type: 'text',
      blur: () => {
        blurCalls += 1;
        fakeDoc.activeElement = bodyEl;
      },
    };
    const fakeDoc: { activeElement: unknown } = { activeElement: textInput };
    const fakeWindow: ModalWindowLike = {
      document: fakeDoc,
      addEventListener: (type, fn, options) => {
        listeners.push({ type, fn, capture: options });
      },
      removeEventListener: (type, fn, options) => {
        const idx = listeners.findIndex(
          (l) => l.type === type && l.fn === fn && l.capture === options,
        );
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };

    let focusCalls = 0;
    const opener: FocusableElement = {
      isConnected: true,
      focus: () => {
        focusCalls += 1;
      },
    };
    const captured = settingsDrawerMod.captureReturnFocusTarget(opener, null);
    let closeCalls = 0;
    const handleDismiss = () => {
      closeCalls += 1;
      settingsDrawerMod.restoreFocusToElement(captured);
    };

    const detach = settingsDrawerMod.attachModalEscapeListener(fakeWindow, handleDismiss);
    expect(listeners).toHaveLength(1);

    // First Escape while an input is focused: blurs input, stops propagation, leaves modal open.
    let esc1Prevented = false;
    let esc1Stopped = false;
    listeners[0].fn({
      key: 'Escape',
      target: textInput,
      preventDefault: () => {
        esc1Prevented = true;
      },
      stopPropagation: () => {
        esc1Stopped = true;
      },
    });
    expect(esc1Prevented).toBe(true);
    expect(esc1Stopped).toBe(true);
    expect(blurCalls).toBe(1);
    expect(fakeDoc.activeElement).toBe(bodyEl);
    expect(closeCalls).toBe(0);
    expect(focusCalls).toBe(0);

    // Second Escape when no editable element is focused: dismisses modal and restores opener focus.
    let esc2Prevented = false;
    let esc2Stopped = false;
    listeners[0].fn({
      key: 'Escape',
      target: bodyEl,
      preventDefault: () => {
        esc2Prevented = true;
      },
      stopPropagation: () => {
        esc2Stopped = true;
      },
    });
    expect(esc2Prevented).toBe(true);
    expect(esc2Stopped).toBe(true);
    expect(blurCalls).toBe(1);
    expect(closeCalls).toBe(1);
    expect(focusCalls).toBe(1);

    detach();
    expect(listeners).toHaveLength(0);
  });

  it('closes on genuine outside backdrop clicks, ignores inside clicks and inside-to-outside drags, and returns focus', () => {
    const backdrop = { id: 'backdrop' };
    const modalContent = { id: 'modal-content' };

    let focusCalls = 0;
    const opener: FocusableElement = {
      isConnected: true,
      focus: () => {
        focusCalls += 1;
      },
    };

    let closeCalls = 0;
    const controller = settingsDrawerMod.createBackdropDismissController(() => {
      closeCalls += 1;
      settingsDrawerMod.restoreFocusToElement(opener);
    });

    // Click inside modal does not dismiss.
    controller.onMouseDown({ target: modalContent, currentTarget: backdrop });
    controller.onClick({ target: modalContent, currentTarget: backdrop });
    expect(closeCalls).toBe(0);
    expect(focusCalls).toBe(0);

    // Drag starting inside modal and releasing on backdrop must not dismiss.
    controller.onMouseDown({ target: modalContent, currentTarget: backdrop });
    controller.onClick({ target: backdrop, currentTarget: backdrop });
    expect(closeCalls).toBe(0);
    expect(focusCalls).toBe(0);

    // Subsequent genuine click on backdrop dismisses and restores focus.
    controller.onMouseDown({ target: backdrop, currentTarget: backdrop });
    controller.onClick({ target: backdrop, currentTarget: backdrop });
    expect(closeCalls).toBe(1);
    expect(focusCalls).toBe(1);

    // Synthetic backdrop click without prior mousedown also dismisses.
    controller.onClick({ target: backdrop, currentTarget: backdrop });
    expect(closeCalls).toBe(2);
    expect(focusCalls).toBe(2);
  });

  it('captures and restores focus safely across topbar clicks, keyboard focus, and disconnected elements', () => {
    let topbarFocusCalls = 0;
    const topbarBtn: FocusableElement = {
      isConnected: true,
      focus: () => {
        topbarFocusCalls += 1;
      },
    };
    const searchInput: FocusableElement = {
      isConnected: true,
      focus: () => {},
    };
    const bodyEl = { tagName: 'BODY' };
    const htmlEl = { tagName: 'HTML' };

    // App helper resolves [data-testid="topbar-settings-btn"] even when focus is on body or another input.
    const resolvedWithBodyActive = appMod.resolveSettingsTriggerElement({
      activeElement: bodyEl,
      body: bodyEl,
      documentElement: htmlEl,
      querySelector: (sel: string) =>
        sel === '[data-testid="topbar-settings-btn"]' ? topbarBtn : null,
    });
    expect(resolvedWithBodyActive).toBe(topbarBtn);

    const resolvedFallbackToActive = appMod.resolveSettingsTriggerElement({
      activeElement: searchInput,
      body: bodyEl,
      documentElement: htmlEl,
      querySelector: () => null,
    });
    expect(resolvedFallbackToActive).toBe(searchInput);

    expect(
      appMod.resolveSettingsTriggerElement({
        activeElement: bodyEl,
        body: bodyEl,
        documentElement: htmlEl,
        querySelector: () => null,
      }),
    ).toBeNull();

    // captureReturnFocusTarget prefers explicit target, ignores body/documentElement, and falls back to activeElement.
    expect(
      settingsDrawerMod.captureReturnFocusTarget(topbarBtn, {
        activeElement: searchInput,
        body: bodyEl,
        documentElement: htmlEl,
      }),
    ).toBe(topbarBtn);
    expect(
      settingsDrawerMod.captureReturnFocusTarget(null, {
        activeElement: bodyEl,
        body: bodyEl,
        documentElement: htmlEl,
      }),
    ).toBeNull();
    expect(
      settingsDrawerMod.captureReturnFocusTarget(null, {
        activeElement: searchInput,
        body: bodyEl,
        documentElement: htmlEl,
      }),
    ).toBe(searchInput);

    // restoreFocusToElement guards null/undefined and disconnected elements.
    expect(settingsDrawerMod.restoreFocusToElement(null)).toBe(false);
    expect(settingsDrawerMod.restoreFocusToElement(undefined)).toBe(false);
    let disconnectedFocusCalls = 0;
    expect(
      settingsDrawerMod.restoreFocusToElement({
        isConnected: false,
        focus: () => {
          disconnectedFocusCalls += 1;
        },
      }),
    ).toBe(false);
    expect(disconnectedFocusCalls).toBe(0);

    expect(settingsDrawerMod.restoreFocusToElement(topbarBtn)).toBe(true);
    expect(topbarFocusCalls).toBe(1);
  });
});
