import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  changeInterfaceScale,
  formatInterfaceScale,
  INTERFACE_SCALE_DEFAULT,
  INTERFACE_SCALE_STOPS,
  isInterfaceScale,
  loadAndApplyInterfaceScale,
  normalizeInterfaceScale,
  type InterfaceScaleBridge,
} from '../../src/shared/interface-scale';
import type { AppSettings, ArtistProfile, UserProfile, VaultState } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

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
    vaultState: VaultState;
    onAddVault: () => void;
    onSwitchVault: (vaultId: string) => void;
    onUpdateVault: (
      vaultId: string,
      patch: { label?: string; artistName?: string | null },
    ) => Promise<void>;
    onRemoveVault: (vaultId: string) => Promise<void>;
    initialData?: SettingsDrawerInitialData;
  }>;
}

interface InterfaceScaleControlModule {
  InterfaceScaleControl: React.FC<{
    value: number | undefined;
    onChange: (next: number) => void;
  }>;
  INTERFACE_SCALE_HELP: string;
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    artworkFilenameTemplate: '',
    exhibitionFilenameTemplate: '',
    folderStructurePreset: 'default_yy',
    showStackIndicators: true,
    jpegLongEdge: 2400,
    enableTpdfDither: true,
    gridColumns: 4,
    exportPacks: [],
    requiredFields: ['title', 'year'],
    ...overrides,
  };
}

function makeInitialData(settings: AppSettings): SettingsDrawerInitialData {
  return {
    userProfile: { displayName: 'Katarzyna Kobro', role: 'artist' },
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
    settings,
    prefsPath: '/home/test/.config/teka/preferences.json',
  };
}

let settingsDrawerMod: SettingsDrawerModule;
let controlMod: InterfaceScaleControlModule;

/** The drawer's static markup is enough to inspect the control; clicking is tested separately. */
function renderDrawer(settings: AppSettings): string {
  return renderToStaticMarkup(
    React.createElement(settingsDrawerMod.SettingsDrawer, {
      onClose: () => {},
      onSettingsSaved: () => {},
      vaultState: {
        vaults: [
          { id: 'vault-1', path: '/vaults/studio', label: 'Studio', artistName: 'Katarzyna Kobro' },
        ],
        activeVaultId: 'vault-1',
      },
      onAddVault: () => {},
      onSwitchVault: () => {},
      onUpdateVault: async () => {},
      onRemoveVault: async () => {},
      initialData: makeInitialData(settings),
    }),
  );
}

function findElementByTestId(
  node: React.ReactNode,
  testId: string,
): React.ReactElement<Record<string, unknown>> | null {
  if (!React.isValidElement(node)) return null;
  const element = node as React.ReactElement<Record<string, unknown>>;
  if (element.props['data-testid'] === testId) return element;
  const children = element.props.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = findElementByTestId(child as React.ReactNode, testId);
    if (found) return found;
  }
  return null;
}

function makeBridge(stored: Partial<AppSettings> = {}) {
  const settings = makeSettings(stored);
  const setInterfaceScale = vi.fn<(factor: number) => void>();
  const saveAppSettings = vi.fn(async (next: AppSettings) => next);
  const bridge: InterfaceScaleBridge = {
    getAppSettings: async () => settings,
    saveAppSettings,
    setInterfaceScale,
  };
  return { bridge, settings, setInterfaceScale, saveAppSettings };
}

describe('S11b Interface scale', () => {
  let server: ViteDevServer;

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
    controlMod = (await server.ssrLoadModule(
      '/src/renderer/components/InterfaceScaleControl.tsx',
    )) as unknown as InterfaceScaleControlModule;
  });

  afterEach(() => {
    if (hadOwnWindow) globalWithWindow.window = originalWindow;
    else delete globalWithWindow.window;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('a fresh profile reports 100%, and junk or out-of-range stored values load as 100%', async () => {
    const tmpRoot = createTempDir('teka-interface-scale-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;

    const fresh = new ArchiveService(platform, stubExiftool);
    try {
      expect(fresh.getAppSettings().interfaceScale).toBe(INTERFACE_SCALE_DEFAULT);
    } finally {
      await fresh.close();
    }

    const prefsPath = path.join(configDir, 'preferences.json');
    for (const junk of ['junk', 9, -2, null, { nested: true }]) {
      fs.writeFileSync(
        prefsPath,
        JSON.stringify({ appSettings: { interfaceScale: junk } }, null, 2),
        'utf8',
      );
      const loaded = new ArchiveService(platform, stubExiftool);
      try {
        expect(loaded.getAppSettings().interfaceScale).toBe(INTERFACE_SCALE_DEFAULT);
      } finally {
        await loaded.close();
      }
    }

    // An in-range value with float noise snaps to a stop instead of being thrown away.
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({ appSettings: { interfaceScale: 1.2000000000000002 } }, null, 2),
      'utf8',
    );
    const snapped = new ArchiveService(platform, stubExiftool);
    try {
      expect(snapped.getAppSettings().interfaceScale).toBe(1.2);
    } finally {
      await snapped.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('choosing 120% calls the exposed bridge once with 1.2 and persists through saveAppSettings', async () => {
    const { bridge, setInterfaceScale, saveAppSettings } = makeBridge({ gridColumns: 5 });

    const saved = await changeInterfaceScale(1.2, bridge);

    expect(setInterfaceScale).toHaveBeenCalledTimes(1);
    expect(setInterfaceScale).toHaveBeenCalledWith(1.2);
    expect(saveAppSettings).toHaveBeenCalledTimes(1);
    expect(saveAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({ interfaceScale: 1.2, gridColumns: 5 }),
    );
    expect(saved.interfaceScale).toBe(1.2);

    // A value outside 0.8–1.4 never reaches the window: it falls back to 100%.
    const outOfRange = makeBridge();
    await changeInterfaceScale(3, outOfRange.bridge);
    expect(outOfRange.setInterfaceScale).toHaveBeenCalledTimes(1);
    expect(outOfRange.setInterfaceScale).toHaveBeenCalledWith(1);
    expect(outOfRange.saveAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({ interfaceScale: 1 }),
    );
  });

  it('reloading with 120% stored calls the bridge once on startup with 1.2', async () => {
    const { bridge, setInterfaceScale } = makeBridge({ interfaceScale: 1.2 });

    const applied = await loadAndApplyInterfaceScale(bridge);

    expect(applied).toBe(1.2);
    expect(setInterfaceScale).toHaveBeenCalledTimes(1);
    expect(setInterfaceScale).toHaveBeenCalledWith(1.2);

    const junkStored = makeBridge({ interfaceScale: 9 });
    await loadAndApplyInterfaceScale(junkStored.bridge);
    expect(junkStored.setInterfaceScale).toHaveBeenCalledWith(1);

    const absent = makeBridge();
    await loadAndApplyInterfaceScale(absent.bridge);
    expect(absent.setInterfaceScale).toHaveBeenCalledWith(1);
  });

  it('leaves the grid density alone when the interface scale changes', async () => {
    const tmpRoot = createTempDir('teka-interface-scale-density-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;

    const svc = new ArchiveService(platform, stubExiftool);
    try {
      const initial = svc.getAppSettings();
      const withDensity = svc.saveAppSettings({ ...initial, gridColumns: 6 });
      expect(withDensity.gridColumns).toBe(6);

      // The scale change the renderer performs: read the latest, keep every other field.
      const { bridge } = makeBridge(withDensity);
      await changeInterfaceScale(1.4, bridge);

      const afterScale = svc.saveAppSettings({ ...withDensity, interfaceScale: 1.4 });
      expect(afterScale.gridColumns).toBe(6);
      expect(afterScale.interfaceScale).toBe(1.4);
    } finally {
      await svc.close();
    }

    const reopened = new ArchiveService(platform, stubExiftool);
    try {
      expect(reopened.getAppSettings().gridColumns).toBe(6);
      expect(reopened.getAppSettings().interfaceScale).toBe(1.4);
    } finally {
      await reopened.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('shows the control in Settings with a visible current value and refuses values outside 0.8–1.4', () => {
    globalWithWindow.window = {};
    const html = renderDrawer(makeSettings({ interfaceScale: 1.2 }));

    expect(html).toContain('data-testid="settings-interface-scale"');
    expect(html).toContain('Interface Scale');
    expect(html).toContain('data-testid="settings-interface-scale-value"');
    expect(html).toMatch(/data-testid="settings-interface-scale-value"[^>]*>120%</);
    for (const stop of INTERFACE_SCALE_STOPS) {
      expect(html).toContain(`data-testid="settings-interface-scale-${Math.round(stop * 100)}"`);
    }
    expect(html.replace(/&#x27;/g, "'")).toContain(controlMod.INTERFACE_SCALE_HELP);

    expect(normalizeInterfaceScale(0.79)).toBe(1);
    expect(normalizeInterfaceScale(1.41)).toBe(1);
    expect(normalizeInterfaceScale(2)).toBe(1);
    expect(normalizeInterfaceScale(-1)).toBe(1);
    expect(normalizeInterfaceScale('1.2')).toBe(1);
    expect(normalizeInterfaceScale(Number.NaN)).toBe(1);
    expect(normalizeInterfaceScale(undefined)).toBe(1);
    expect(isInterfaceScale(0.7)).toBe(false);
    expect(isInterfaceScale(1.5)).toBe(false);
    expect(isInterfaceScale(0.8)).toBe(true);
    expect(isInterfaceScale(1.4)).toBe(true);
    expect(formatInterfaceScale(1)).toBe('100%');

    // The hookless control only ever hands an offered stop to its owner.
    const onChange = vi.fn<(next: number) => void>();
    const tree = controlMod.InterfaceScaleControl({
      value: 1,
      onChange,
    }) as React.ReactElement;
    const button = findElementByTestId(tree, 'settings-interface-scale-120');
    expect(button).not.toBeNull();
    (button?.props.onClick as () => void)();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(1.2);
  });
});
