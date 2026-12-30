import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { countryForCity, searchCities } from '../../src/core/geo/gazetteer';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { CompleteFirstRunIdentityInput } from '../../src/shared/ipc';
import type { MediumPart } from '../../src/shared/medium-parts';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import {
  DEFAULT_USER_DISPLAY_NAME,
  isDefaultUserDisplayName,
  resolveCreditArtistName,
} from '../../src/shared/profile';
import type {
  AppSettings,
  AppStage,
  ArchiveSummary,
  ArtistProfile,
  ImageStack,
  UserProfile,
  VaultState,
} from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface StageShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  needsFirstRunIdentity: boolean;
  modalOpen: boolean;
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
  isFirstRunGateActive: (
    vaultIdentityStatus: VaultIdentityStatus | null | undefined,
  ) => boolean;
  canSwitchStage: (needsFirstRunIdentity: boolean) => boolean;
  canOpenSettings: (needsFirstRunIdentity: boolean) => boolean;
  resolveSettingsIdentityLocked: (
    vaultIdentityStatus: VaultIdentityStatus | null | undefined,
  ) => boolean | undefined;
  resolveStageShortcutAction: (input: StageShortcutInput) => AppStage | null;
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
    identityLocked?: boolean;
  }>;
}

interface StepContextDefaults {
  artistName: string;
  displayName: string;
  city: string;
  country: string;
  creditTemplate: string;
  untitledWord: string;
  defaultMedium: string;
  defaultCopyright: string;
}

interface StepContextModule {
  StepContext: React.FC<{
    branch: 'studio' | 'event' | 'mixed';
    initialName: string;
    initialContext: {
      captureType: 'studio' | 'exhibition' | 'mixed';
      photographer: string;
      eventName: string;
      credit: string;
      year: string;
      venue: string;
      city: string;
      country: string;
      curator: string[];
      untitledWord: string;
      withArtists: string[];
      artistName: string;
      defaultMedium: string;
      defaultCopyright: string;
      openingDate?: string;
    } | null;
    defaults: StepContextDefaults;
    onNext: (payload: unknown) => void;
    busy: boolean;
    error: string | null;
  }>;
}

interface IngestWizardModule {
  resolveWizardDefaultCredit: (input: {
    creditTemplate: string;
    artistProfileName: string;
    userDisplayName: string;
    photographer: string;
    venue: string;
    year: string;
  }) => string;
}

interface DescribeStageModule {
  resolveDescribePhotographerCredit: (input: {
    creditTemplate: string;
    artistName: string;
    userDisplayName: string;
    photographer: string;
    venue: string;
    year: string;
  }) => string;
}

interface DetailsPanelCreditModule {
  buildInitialSingleDraft: (
    stack: ImageStack,
    prefill?: {
      defaultCreditLine?: string;
      defaultCopyright?: string;
      artistName?: string;
      userDisplayName?: string;
    },
  ) => {
    photographer: string;
    credit: string;
    copyright: string;
  };
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/empty-vault',
    archiveHash: 'hash-empty-1',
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
        path: '/vaults/empty-vault',
        label: 'Empty Studio Vault',
        artistName: null,
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeSettingsInitialData(userProfile: UserProfile): SettingsDrawerInitialData {
  return {
    userProfile,
    profile: {
      artistName: '',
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

describe('FIX-3: First-run identity gate enforcement & Settings lock wiring', () => {
  let server: ViteDevServer;
  let appMod: AppModule;
  let settingsDrawerMod: SettingsDrawerModule;
  let stepContextMod: StepContextModule;
  let ingestWizardMod: IngestWizardModule;
  let describeStageMod: DescribeStageModule;
  let detailsPanelMod: DetailsPanelCreditModule;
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
    settingsDrawerMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as unknown as StepContextModule;
    ingestWizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
    describeStageMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
    detailsPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelCreditModule;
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

  it('locks stage switching, settings opening, and stage shortcuts while needsFirstRunIdentity is true', () => {
    const needsFirstRun: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: false,
      isEmptyVault: true,
      needsFirstRunIdentity: true,
      profile: { displayName: '', role: 'artist' },
    };
    const completed: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
    };

    expect(appMod.isFirstRunGateActive(null)).toBe(false);
    expect(appMod.isFirstRunGateActive(undefined)).toBe(false);
    expect(appMod.isFirstRunGateActive(needsFirstRun)).toBe(true);
    expect(appMod.isFirstRunGateActive(completed)).toBe(false);

    expect(appMod.canSwitchStage(true)).toBe(false);
    expect(appMod.canSwitchStage(false)).toBe(true);
    expect(appMod.canOpenSettings(true)).toBe(false);
    expect(appMod.canOpenSettings(false)).toBe(true);

    expect(appMod.resolveSettingsIdentityLocked(null)).toBeUndefined();
    expect(appMod.resolveSettingsIdentityLocked(undefined)).toBeUndefined();
    expect(appMod.resolveSettingsIdentityLocked(needsFirstRun)).toBe(false);
    expect(appMod.resolveSettingsIdentityLocked(completed)).toBe(true);

    for (const key of ['b', 'i', 'p', '1', '2', '3']) {
      expect(
        appMod.resolveStageShortcutAction({
          key,
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
          needsFirstRunIdentity: true,
          modalOpen: false,
        }),
      ).toBeNull();
      expect(
        appMod.resolveStageShortcutAction({
          key,
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          needsFirstRunIdentity: false,
          modalOpen: true,
        }),
      ).toBeNull();
    }

    expect(
      appMod.resolveStageShortcutAction({
        key: 'b',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBe('browse');
    expect(
      appMod.resolveStageShortcutAction({
        key: 'i',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBe('ingest');
    expect(
      appMod.resolveStageShortcutAction({
        key: 'p',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBe('portfolio');
    for (const key of ['1', '2', '3']) {
      expect(
        appMod.resolveStageShortcutAction({
          key,
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
          needsFirstRunIdentity: false,
          modalOpen: false,
        }),
      ).toBeNull();
    }
  });

  it('renders FirstRunIdentityGate with inert TopBar and hides LeftSidebar, Ingest, and Settings while needsFirstRunIdentity is true', () => {
    const needsFirstRunStatus: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: false,
      isEmptyVault: true,
      needsFirstRunIdentity: true,
      profile: { displayName: '', role: 'artist' },
    };

    const browseHtml = renderApp({
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: needsFirstRunStatus.profile,
      vaultIdentityStatus: needsFirstRunStatus,
      stage: 'browse',
    });

    expect(browseHtml).toContain('data-testid="first-run-identity-gate"');
    expect(browseHtml).toContain('Empty Studio Vault');
    expect(browseHtml).not.toContain('data-testid="view-tab-artworks"');
    expect(browseHtml).not.toContain('data-testid="settings-modal"');

    const topbarShellMatch = browseHtml.match(/<div\b[^>]*data-testid="topbar-shell"[^>]*>/i);
    expect(topbarShellMatch).not.toBeNull();
    expect(topbarShellMatch![0]).toMatch(/\binert(?:=""|\b)/i);
    expect(getAttr(topbarShellMatch![0], 'aria-hidden')).toBe('true');

    for (const bypassedStage of ['browse', 'ingest'] as const) {
      const bypassedHtml = renderApp({
        summary: makeSummary(),
        vaultState: makeVaultState(),
        userProfile: needsFirstRunStatus.profile,
        vaultIdentityStatus: needsFirstRunStatus,
        stage: bypassedStage,
        showSettings: true,
        settingsInitialData: makeSettingsInitialData(needsFirstRunStatus.profile),
      });

      expect(bypassedHtml).toContain('data-testid="first-run-identity-gate"');
      expect(bypassedHtml).not.toContain('data-testid="ingest-stage"');
      expect(bypassedHtml).not.toContain('data-testid="view-tab-artworks"');
      expect(bypassedHtml).not.toContain('data-testid="settings-modal"');
    }
  });

  it('unlocks workspace and passes identityLocked=true to Settings once first run is complete, while keeping pre-vault Settings unlocked', () => {
    const completedStatus: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
    };

    const completedHtml = renderApp({
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: completedStatus.profile,
      vaultIdentityStatus: completedStatus,
      stage: 'browse',
      showSettings: true,
      settingsInitialData: makeSettingsInitialData(completedStatus.profile),
    });

    expect(completedHtml).not.toContain('data-testid="first-run-identity-gate"');
    expect(completedHtml).toContain('data-testid="view-tab-artworks"');
    expect(completedHtml).toContain('data-testid="settings-modal"');

    const completedShellMatch = completedHtml.match(/<div\b[^>]*data-testid="topbar-shell"[^>]*>/i);
    expect(completedShellMatch).not.toBeNull();
    expect(completedShellMatch![0]).not.toMatch(/\binert(?:=""|\b)/i);

    const lockedNameMatch = completedHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(lockedNameMatch).not.toBeNull();
    expect(lockedNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(getAttr(lockedNameMatch![0], 'aria-readonly')).toBeNull();
    expect(completedHtml).toContain('data-testid="profile-role-readonly"');
    // Settings keeps the Display Name field editable even though first run no longer asks for one.
    expect(completedHtml).toContain('Display Name');

    const preVaultHtml = renderApp({
      summary: null,
      vaultState: { vaults: [], activeVaultId: null },
      userProfile: { displayName: '', role: 'artist' },
      vaultIdentityStatus: null,
      stage: 'browse',
      showSettings: true,
      settingsInitialData: makeSettingsInitialData({ displayName: '', role: 'artist' }),
    });

    const preVaultShellMatch = preVaultHtml.match(/<div\b[^>]*data-testid="topbar-shell"[^>]*>/i);
    expect(preVaultShellMatch).not.toBeNull();
    expect(preVaultShellMatch![0]).not.toMatch(/\binert(?:=""|\b)/i);
    expect(preVaultHtml).toContain('data-testid="settings-modal"');

    const preVaultNameMatch = preVaultHtml.match(
      /<input\b[^>]*data-testid="profile-display-name"[^>]*>/i,
    );
    expect(preVaultNameMatch).not.toBeNull();
    expect(preVaultNameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(preVaultHtml).toContain('data-testid="profile-role-artist"');
    expect(preVaultHtml).toContain('data-testid="profile-role-gallerist"');
    expect(preVaultHtml).not.toContain('data-testid="profile-role-readonly"');
  });

  it('starts a fresh vault at TEKA and shows an edited display name in the top-bar wordmark', () => {
    const freshStatus: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: false,
      isEmptyVault: true,
      needsFirstRunIdentity: true,
      profile: { displayName: 'TEKA', role: 'artist' },
    };

    const freshHtml = renderApp({
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: freshStatus.profile,
      vaultIdentityStatus: freshStatus,
      stage: 'browse',
    });
    expect(freshHtml).toContain('data-testid="first-run-identity-gate"');
    // A new vault no longer asks for a display name: the field and its helper wording are gone.
    expect(freshHtml).not.toContain('data-testid="first-run-display-name"');
    expect(freshHtml).not.toContain('starts as');
    expect(freshHtml).not.toContain('can be changed any time in Settings');

    const completedStatus: VaultIdentityStatus = {
      ...freshStatus,
      hasVaultProfile: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'Studio Label', role: 'artist' },
    };
    const completedHtml = renderApp({
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: completedStatus.profile,
      vaultIdentityStatus: completedStatus,
      stage: 'browse',
    });
    const wordmarkMatch = completedHtml.match(
      /<button\b[^>]*data-testid="topbar-wordmark"[^>]*>([\s\S]*?)<\/button>/i,
    );
    expect(wordmarkMatch).not.toBeNull();
    expect(wordmarkMatch![1].trim()).toBe('Studio Label');
  });

  it('offers the two title-language pickers at first run with English preselected (D-143)', () => {
    const needsFirstRunStatus: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: false,
      isEmptyVault: true,
      needsFirstRunIdentity: true,
      profile: { displayName: 'TEKA', role: 'artist' },
    };

    const html = renderApp({
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: needsFirstRunStatus.profile,
      vaultIdentityStatus: needsFirstRunStatus,
      stage: 'browse',
    });

    const mainSelect = html.match(
      /<select\b[^>]*data-testid="first-run-main-language"[^>]*>([\s\S]*?)<\/select>/i,
    );
    expect(mainSelect).not.toBeNull();
    expect(mainSelect![1]).toMatch(/<option[^>]*value="en"[^>]*selected(?:=""|\b)[^>]*>English<\/option>/i);
    expect(html).toContain('Language of titles');
    expect(html).toContain('This language decides titles and file names.');
    expect(html).toContain('data-testid="first-run-second-language"');

    const secondSelect = html.match(
      /<select\b[^>]*data-testid="first-run-second-language"[^>]*>([\s\S]*?)<\/select>/i,
    );
    expect(secondSelect).not.toBeNull();
    expect(secondSelect![1]).toMatch(
      /<option[^>]*value=""[^>]*selected(?:=""|\b)[^>]*>None<\/option>/i,
    );
  });

  it('persists the chosen second language into the vault profile through completeFirstRunIdentity', async () => {
    const tmpRoot = createTempDir('teka-first-run-languages-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);
    try {
      await svc.addVault({ path: vaultDir, label: 'Quiet Vault' });
      const status = svc.completeFirstRunIdentity({
        displayName: 'Ada Nowak',
        role: 'artist',
        mainLanguage: 'en',
        secondLanguage: 'pl',
      });

      expect(status.mainLanguage).toBe('en');
      expect(status.secondLanguage).toBe('pl');
      expect(svc.getVaultLanguages()).toEqual({ mainLanguage: 'en', secondLanguage: 'pl' });
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('completes first run without a display name and stores the TEKA placeholder', async () => {
    const tmpRoot = createTempDir('teka-first-run-no-name-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);
    try {
      await svc.addVault({ path: vaultDir, label: 'Quiet Vault' });
      const status = svc.completeFirstRunIdentity({ role: 'artist' });

      expect(status.profile).toEqual({
        displayName: DEFAULT_USER_DISPLAY_NAME,
        role: 'artist',
      });
      expect(svc.getUserProfile().displayName).toBe(DEFAULT_USER_DISPLAY_NAME);
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('does not rename the artist during first run', async () => {
    const tmpRoot = createTempDir('teka-first-run-artist-name-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);
    try {
      await svc.addVault({ path: vaultDir, label: 'Quiet Vault' });
      svc.saveArtistProfile({
        artistName: 'Ada Nowak',
        defaultMedium: 'Oil on canvas',
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: '',
      });

      const status = svc.completeFirstRunIdentity({ role: 'artist' });

      expect(svc.getArtistProfile().artistName).toBe('Ada Nowak');
      expect(status.profile.displayName).toBe('TEKA');
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('keeps SettingsDrawer identity editable when fed resolveSettingsIdentityLocked for a vault still needing first run', () => {
    const needsFirstRunStatus: VaultIdentityStatus = {
      vaultRoot: '/vaults/empty-vault',
      hasVaultProfile: false,
      isEmptyVault: true,
      needsFirstRunIdentity: true,
      profile: { displayName: '', role: 'artist' },
    };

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
        identityLocked: appMod.resolveSettingsIdentityLocked(needsFirstRunStatus),
        initialData: makeSettingsInitialData(needsFirstRunStatus.profile),
      }),
    );

    const nameMatch = html.match(/<input\b[^>]*data-testid="profile-display-name"[^>]*>/i);
    expect(nameMatch).not.toBeNull();
    expect(nameMatch![0]).not.toMatch(/\breadonly(?:=""|\b)/i);
    expect(html).toContain('data-testid="profile-role-artist"');
    expect(html).toContain('data-testid="profile-role-gallerist"');
    expect(html).not.toContain('data-testid="profile-role-readonly"');
  });

  it('excludes the cosmetic TEKA placeholder from credit artist resolution helpers', () => {
    expect(isDefaultUserDisplayName('TEKA')).toBe(true);
    expect(isDefaultUserDisplayName('  TEKA  ')).toBe(true);
    expect(isDefaultUserDisplayName('Katarzyna Kobro')).toBe(false);
    expect(isDefaultUserDisplayName('')).toBe(false);

    expect(
      resolveCreditArtistName({
        artistName: '',
        displayName: 'TEKA',
      }),
    ).toBe('');
    expect(
      resolveCreditArtistName({
        artistName: '',
        displayName: ' TEKA ',
        fallback: 'Maria Nowak',
      }),
    ).toBe('Maria Nowak');
    expect(
      resolveCreditArtistName({
        artistName: '',
        displayName: 'Katarzyna Kobro',
        fallback: 'Maria Nowak',
      }),
    ).toBe('Katarzyna Kobro');
    expect(
      resolveCreditArtistName({
        artistName: 'Ada Nowak',
        displayName: 'Katarzyna Kobro',
        fallback: 'Maria Nowak',
      }),
    ).toBe('Ada Nowak');
    expect(
      resolveCreditArtistName({
        artistName: 'TEKA',
        displayName: 'TEKA',
      }),
    ).toBe('');
    expect(
      resolveCreditArtistName({
        artistName: 'TEKA',
        displayName: 'TEKA',
        fallback: 'Maria Nowak',
      }),
    ).toBe('Maria Nowak');
  });

  it('prevents the default TEKA placeholder displayName from leaking into derived credits and copyrights on a fresh vault', async () => {
    const tmpRoot = createTempDir('teka-fresh-vault-credits-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);

    let userDisplayName: string;
    let artistName: string;
    let creditTemplate: string;
    let defaultCopyright: string;
    try {
      await svc.addVault({ path: vaultDir, label: 'Fresh Vault' });
      svc.completeFirstRunIdentity({ role: 'artist' });
      const userProfile = svc.getUserProfile();
      const artistProfile = svc.getArtistProfile();
      const ingestDefaults = svc.getIngestDefaults();

      userDisplayName = userProfile.displayName;
      artistName = artistProfile.artistName;
      creditTemplate =
        ingestDefaults.defaultCreditLine ?? artistProfile.defaultCreditLine ?? '© {artist}';
      defaultCopyright = artistProfile.defaultCopyright;

      expect(userDisplayName).toBe(DEFAULT_USER_DISPLAY_NAME);
      expect(artistName).toBe('');
      const storedProfile = JSON.parse(
        fs.readFileSync(path.join(vaultDir, '.teka', 'profile.json'), 'utf8'),
      ) as { artistProfile: { artistName: string } };
      expect(storedProfile.artistProfile.artistName).toBe('');
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }

    globalWithWindow.window = { teka: {} };

    const renderStepContextCredit = (
      defaults: StepContextDefaults,
      photographer = '',
    ): string => {
      const html = renderToStaticMarkup(
        React.createElement(stepContextMod.StepContext, {
          branch: 'event',
          initialName: '',
          initialContext: photographer
            ? {
                captureType: 'exhibition',
                photographer,
                eventName: '',
                credit: '',
                year: '2025',
                venue: '',
                city: '',
                country: '',
                curator: [],
                untitledWord: 'untitled',
                withArtists: [],
                artistName: defaults.artistName,
                defaultMedium: defaults.defaultMedium,
                defaultCopyright: defaults.defaultCopyright,
                openingDate: '2025-05-01',
              }
            : null,
          defaults,
          onNext: () => {},
          busy: false,
          error: null,
        }),
      );
      const inputMatch = html.match(/<input\b[^>]*data-testid="import-credit-input"[^>]*>/i);
      expect(inputMatch).not.toBeNull();
      return getAttr(inputMatch![0], 'value') ?? '';
    };

    const freshDefaults: StepContextDefaults = {
      artistName,
      displayName: userDisplayName,
      city: '',
      country: '',
      creditTemplate,
      untitledWord: 'untitled',
      defaultMedium: '',
      defaultCopyright,
    };

    expect(renderStepContextCredit(freshDefaults)).toBe('');
    expect(renderStepContextCredit({ ...freshDefaults, artistName: '' })).toBe('');
    expect(renderStepContextCredit(freshDefaults, 'Jan Foto')).toBe('© Jan Foto');
    expect(
      renderStepContextCredit({ ...freshDefaults, displayName: 'Katarzyna Kobro' }),
    ).toBe('© Katarzyna Kobro');

    expect(
      ingestWizardMod.resolveWizardDefaultCredit({
        creditTemplate,
        artistProfileName: artistName,
        userDisplayName,
        photographer: '',
        venue: '',
        year: '2025',
      }),
    ).toBe('');
    expect(
      ingestWizardMod.resolveWizardDefaultCredit({
        creditTemplate,
        artistProfileName: artistName,
        userDisplayName: 'Katarzyna Kobro',
        photographer: '',
        venue: '',
        year: '2025',
      }),
    ).toBe('© Katarzyna Kobro');

    expect(
      describeStageMod.resolveDescribePhotographerCredit({
        creditTemplate,
        artistName,
        userDisplayName,
        photographer: '',
        venue: '',
        year: '2025',
      }),
    ).toBe('');
    expect(
      describeStageMod.resolveDescribePhotographerCredit({
        creditTemplate,
        artistName,
        userDisplayName,
        photographer: 'Jan Foto',
        venue: '',
        year: '2025',
      }),
    ).toBe('© Jan Foto');
    expect(
      describeStageMod.resolveDescribePhotographerCredit({
        creditTemplate,
        artistName: 'Ada Nowak',
        userDisplayName,
        photographer: 'Jan Foto',
        venue: '',
        year: '2025',
      }),
    ).toBe('© Ada Nowak');

    const makeBareStack = (overrides?: {
      creator?: string | null;
      photographer?: string | null;
    }): ImageStack => ({
      shotKey: '/vault/2025/25_work/25_work_web',
      baseName: '25_work_web',
      displayTitle: 'Work',
      logicalParentDirNfc: '/vault/2025/25_work',
      relativeFolderNfc: '2025/25_work',
      year: '2025',
      assetRole: 'work_stack',
      files: [],
      previewFile: null,
      hasJpeg: true,
      hasMaster: false,
      hasRaw: false,
      hasCloudOnlyFiles: false,
      totalSizeBytes: 0,
      latestMtimeMs: 0,
      parsed: {
        year: '2025',
        title: 'Work',
        dimensionsRaw: null,
        shotVariant: 'wall',
        venue: null,
      },
      metadata: {
        assetType: 'artwork',
        shotVariant: 'wall',
        artworks: [
          {
            invNo: '2025_001',
            title: 'Work',
            creator: overrides?.creator ?? null,
            creators: overrides?.creator ? [overrides.creator] : [],
            year: '2025',
            medium: null,
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: null,
            copyright: null,
          },
        ],
        eventTitle: null,
        eventKind: null,
        showKind: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: overrides?.photographer ?? null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      },
    });

    const barePrefill = {
      defaultCreditLine: creditTemplate,
      defaultCopyright: '© {artist}, {year}',
      artistName,
      userDisplayName,
    };

    const emptyShotDraft = detailsPanelMod.buildInitialSingleDraft(makeBareStack(), barePrefill);
    expect(emptyShotDraft.credit).toBe('');
    expect(emptyShotDraft.copyright).not.toContain('TEKA');

    const emptyArtistDraft = detailsPanelMod.buildInitialSingleDraft(makeBareStack(), {
      ...barePrefill,
      artistName: '',
    });
    expect(emptyArtistDraft.credit).toBe('');
    expect(emptyArtistDraft.copyright).not.toContain('TEKA');

    const photoShotDraft = detailsPanelMod.buildInitialSingleDraft(
      makeBareStack({ photographer: 'Jan Foto' }),
      barePrefill,
    );
    expect(photoShotDraft.credit).toBe('© Jan Foto');
    expect(photoShotDraft.copyright).not.toContain('TEKA');

    const creatorShotDraft = detailsPanelMod.buildInitialSingleDraft(
      makeBareStack({ creator: 'Maria Nowak' }),
      barePrefill,
    );
    expect(creatorShotDraft.credit).toBe('© Maria Nowak');
    expect(creatorShotDraft.copyright).toBe('© Maria Nowak, 2025');

    const customDisplayDraft = detailsPanelMod.buildInitialSingleDraft(makeBareStack(), {
      ...barePrefill,
      userDisplayName: 'Katarzyna Kobro',
    });
    expect(customDisplayDraft.credit).toBe('© Katarzyna Kobro');
    expect(customDisplayDraft.copyright).toBe('© Katarzyna Kobro, 2025');
  });

  it('never synthesizes TEKA in getArtistProfile or writeActiveVaultProfile on fresh vaults', async () => {
    const tmpRoot = createTempDir('teka-no-synth-artist-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultA = path.join(tmpRoot, 'vault-a');
    const vaultB = path.join(tmpRoot, 'vault-b');
    fs.mkdirSync(vaultA, { recursive: true });
    fs.mkdirSync(vaultB, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);

    try {
      await svc.addVault({ path: vaultA, label: 'Vault A' });
      svc.saveVaultLanguages({ mainLanguage: 'en', secondLanguage: 'pl' });
      svc.saveUserProfile({ displayName: DEFAULT_USER_DISPLAY_NAME, role: 'artist' });

      const profilePathA = path.join(vaultA, '.teka', 'profile.json');
      const storedA = JSON.parse(fs.readFileSync(profilePathA, 'utf8')) as {
        artistProfile: { artistName: string };
      };
      expect(storedA.artistProfile.artistName).toBe('');
      expect(svc.getArtistProfile().artistName).toBe('');

      // Even if a stale profile.json already stored 'TEKA' as artistName, getArtistProfile strips it.
      storedA.artistProfile.artistName = DEFAULT_USER_DISPLAY_NAME;
      fs.writeFileSync(profilePathA, JSON.stringify(storedA, null, 2), 'utf8');
      expect(svc.getArtistProfile().artistName).toBe('');

      // A customized displayName on a fresh empty artist vault still seeds artistName.
      await svc.addVault({ path: vaultB, label: 'Vault B' });
      svc.saveUserProfile({ displayName: 'Katarzyna Kobro', role: 'artist' });
      const profilePathB = path.join(vaultB, '.teka', 'profile.json');
      const storedB = JSON.parse(fs.readFileSync(profilePathB, 'utf8')) as {
        artistProfile: { artistName: string };
      };
      expect(storedB.artistProfile.artistName).toBe('Katarzyna Kobro');
      expect(svc.getArtistProfile().artistName).toBe('Katarzyna Kobro');
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });
});

interface FirstRunFormValues {
  role: 'artist' | 'curator' | 'gallerist';
  mainLanguage: string;
  secondLanguage: string;
  artistName: string;
  defaultTypeText: string;
  mediumParts: readonly MediumPart[];
  mediumDraft?: string;
  defaultCity: string;
  defaultCountry: string;
  defaultCopyright: string;
  defaultCreditLine: string;
  representedGalleries: readonly string[];
  galleryDraft?: string;
}

interface FirstRunIdentityGateModule {
  FirstRunIdentityGate: React.FC<{
    vaultLabel: string;
    initialProfile?: UserProfile;
    initialArtistProfile?: Partial<ArtistProfile>;
    initialMainLanguage?: string;
    initialSecondLanguage?: string | null;
    onComplete: (input: CompleteFirstRunIdentityInput) => Promise<void> | void;
  }>;
  buildFirstRunSubmitPayload: (
    values: FirstRunFormValues,
  ) => { ok: true; input: CompleteFirstRunIdentityInput } | { ok: false; error: string };
}

function createFirstRunDomHarness() {
  class FakeEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly key: string;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
    target: unknown = null;
    currentTarget: unknown = null;
    defaultPrevented = false;
    _stopped = false;
    _immediateStopped = false;

    constructor(
      type: string,
      init: {
        bubbles?: boolean;
        cancelable?: boolean;
        key?: string;
        shiftKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
      } = {},
    ) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.key = init.key ?? '';
      this.shiftKey = Boolean(init.shiftKey);
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.altKey = Boolean(init.altKey);
    }

    preventDefault(): void {
      if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation(): void {
      this._stopped = true;
    }

    stopImmediatePropagation(): void {
      this._stopped = true;
      this._immediateStopped = true;
    }
  }

  type Listener = { fn: (ev: FakeEvent) => void; capture: boolean };

  class FakeEventTarget {
    private readonly _listeners = new Map<string, Listener[]>();

    addEventListener(
      type: string,
      fn: (ev: FakeEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type) ?? [];
      list.push({ fn, capture });
      this._listeners.set(type, list);
    }

    removeEventListener(
      type: string,
      fn: (ev: FakeEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
      );
    }

    private _listenersFor(type: string, capture: boolean): Array<(ev: FakeEvent) => void> {
      return (this._listeners.get(type) ?? [])
        .filter((entry) => entry.capture === capture)
        .map((entry) => entry.fn);
    }

    dispatchEvent(event: FakeEvent): boolean {
      if (!event.target) event.target = this;
      const pathList: FakeEventTarget[] = [];
      const g = globalThis as unknown as { document?: FakeDocument; window?: FakeWindow };
      const collectAncestors = (start: FakeEventTarget) => {
        let cur: FakeEventTarget | null = start;
        while (cur) {
          pathList.unshift(cur);
          if (cur instanceof FakeNode) {
            cur = cur.parentNode ?? (cur === g.document ? (g.window ?? null) : null);
          } else {
            cur = null;
          }
        }
      };
      collectAncestors(this);
      for (const node of pathList) {
        if (event._stopped) break;
        event.currentTarget = node;
        for (const fn of node._listenersFor(event.type, true)) {
          fn.call(node, event);
          if (event._immediateStopped) break;
        }
      }
      for (const node of [...pathList].reverse()) {
        if (event._stopped) break;
        event.currentTarget = node;
        for (const fn of node._listenersFor(event.type, false)) {
          fn.call(node, event);
          if (event._immediateStopped) break;
        }
        if (!event.bubbles) break;
      }
      return !event.defaultPrevented;
    }
  }

  class FakeNode extends FakeEventTarget {
    readonly nodeType: number;
    readonly nodeName: string;
    ownerDocument: FakeDocument | null;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    nodeValue: string | null = null;

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      super();
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
    }

    appendChild(child: FakeNode): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }

    removeChild(child: FakeNode): FakeNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    contains(node: FakeNode | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get textContent(): string {
      if (this.nodeType === 3) return this.nodeValue ?? '';
      return this.childNodes.map((c) => c.textContent).join('');
    }

    set textContent(v: string) {
      if (this.nodeType === 3) {
        this.nodeValue = String(v);
        return;
      }
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      if (v !== '' && this.ownerDocument) {
        this.appendChild(this.ownerDocument.createTextNode(String(v)));
      }
    }
  }

  class FakeElement extends FakeNode {
    readonly tagName: string;
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
    private readonly _attrs = new Map<string, string>();
    private _value = '';
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    disabled = false;
    readOnly = false;
    selected = false;
    multiple = false;
    type = '';
    tabIndex = 0;
    selectionStart = 0;
    selectionEnd = 0;

    constructor(tag: string, ownerDocument: FakeDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = tag.toUpperCase();
      this.type =
        this.tagName === 'INPUT' ? 'text' : this.tagName === 'BUTTON' ? 'submit' : '';
      const styleObj: Record<string, string> & {
        setProperty: (k: string, v: string) => void;
        removeProperty: (k: string) => void;
      } = Object.assign(Object.create(null) as Record<string, string>, {
        setProperty: (k: string, v: string) => {
          styleObj[k] = v;
        },
        removeProperty: (k: string) => {
          delete styleObj[k];
        },
      });
      this.style = styleObj;
    }

    get value(): string {
      return this._value;
    }

    set value(v: string) {
      this._value = String(v);
    }

    get children(): FakeElement[] {
      return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
    }

    get options(): FakeElement[] {
      return this.querySelectorAll('option');
    }

    setAttribute(name: string, value: string): void {
      const str = String(value);
      const key = name.toLowerCase();
      this._attrs.set(key, str);
      if (key === 'value') this._value = str;
      if (key === 'type') this.type = str;
    }

    getAttribute(name: string): string | null {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }

    removeAttribute(name: string): void {
      this._attrs.delete(name.toLowerCase());
    }

    hasAttribute(name: string): boolean {
      return this._attrs.has(name.toLowerCase());
    }

    getAttributeNames(): string[] {
      return [...this._attrs.keys()];
    }

    get className(): string {
      return this.getAttribute('class') ?? '';
    }

    set className(v: string) {
      this.setAttribute('class', v);
    }

    get id(): string {
      return this.getAttribute('id') ?? '';
    }

    set id(v: string) {
      this.setAttribute('id', v);
    }

    focus(): void {
      if (!this.ownerDocument || this.ownerDocument.activeElement === this) return;
      const prev = this.ownerDocument.activeElement;
      this.ownerDocument.activeElement = this;
      if (prev && prev !== this.ownerDocument.body) {
        prev.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
      }
      this.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
    }

    blur(): void {
      if (this.ownerDocument && this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
        this.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
      }
    }

    select(): void {}

    attachEvent(): void {}

    detachEvent(): void {}

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      const visit = (node: FakeNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            const matches = attrMatch
              ? child.getAttribute(attrMatch[1]) === attrMatch[2]
              : child.tagName.toLowerCase() === selector.toLowerCase();
            if (matches) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    click(): void {
      if (this.disabled) return;
      const notCancelled = this.dispatchEvent(
        new FakeEvent('click', { bubbles: true, cancelable: true }),
      );
      if (notCancelled && this.tagName === 'BUTTON' && (this.type || 'submit') === 'submit') {
        let cur: FakeNode | null = this.parentNode;
        while (cur) {
          if (cur instanceof FakeElement && cur.tagName === 'FORM') {
            cur.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
            break;
          }
          cur = cur.parentNode;
        }
      }
    }
  }

  class FakeIFrameElement extends FakeElement {}

  class FakeDocument extends FakeNode {
    readonly documentElement: FakeElement;
    readonly body: FakeElement;
    activeElement: FakeElement;
    defaultView: FakeWindow | null = null;
    oninput: unknown = null;

    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new FakeElement('html', this);
      this.body = new FakeElement('body', this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }

    createElement(tag: string): FakeElement {
      return new FakeElement(tag, this);
    }

    createElementNS(_ns: string, tag: string): FakeElement {
      return new FakeElement(tag, this);
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text', this);
      node.nodeValue = String(text);
      return node;
    }

    createComment(text: string): FakeNode {
      const node = new FakeNode(8, '#comment', this);
      node.nodeValue = String(text);
      return node;
    }

    createDocumentFragment(): FakeNode {
      return new FakeNode(11, '#document-fragment', this);
    }

    querySelector(selector: string): FakeElement | null {
      return this.documentElement.querySelector(selector);
    }

    querySelectorAll(selector: string): FakeElement[] {
      return this.documentElement.querySelectorAll(selector);
    }
  }

  class FakeWindow extends FakeEventTarget {
    readonly document: FakeDocument;
    readonly window: FakeWindow;
    readonly Node = FakeNode;
    readonly Element = FakeElement;
    readonly HTMLElement = FakeElement;
    readonly HTMLInputElement = FakeElement;
    readonly HTMLButtonElement = FakeElement;
    readonly HTMLIFrameElement = FakeIFrameElement;
    readonly Event = FakeEvent;
    readonly KeyboardEvent = FakeEvent;
    readonly MouseEvent = FakeEvent;

    constructor(document: FakeDocument) {
      super();
      this.document = document;
      this.window = this;
      document.defaultView = this;
    }
  }

  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const g = globalThis as unknown as Record<string, unknown>;
  const keys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLIFrameElement',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const key of keys) {
    saved.set(key, {
      had: Object.prototype.hasOwnProperty.call(g, key),
      value: g[key],
    });
  }

  g.window = win;
  g.document = doc;
  g.Node = FakeNode;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLInputElement = FakeElement;
  g.HTMLButtonElement = FakeElement;
  g.HTMLIFrameElement = FakeIFrameElement;
  g.Event = FakeEvent;
  g.KeyboardEvent = FakeEvent;
  g.MouseEvent = FakeEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    win,
    doc,
    container,
    FakeEvent,
    FakeElement,
    cleanup: () => {
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) {
          g[key] = prev.value;
        } else {
          delete g[key];
        }
      }
    },
  };
}

describe('GAP-3: FirstRunIdentityGate archive defaults and represented galleries', () => {
  let server: ViteDevServer;
  let gateMod: FirstRunIdentityGateModule;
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
    gateMod = (await server.ssrLoadModule(
      '/src/renderer/components/FirstRunIdentityGate.tsx',
    )) as unknown as FirstRunIdentityGateModule;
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

  it('renders Q3 archive default fields, vault-only gallery note, pre-populates initialArtistProfile, and omits legacy display-name wording', () => {
    globalWithWindow.window = { teka: {} };

    const freshHtml = renderToStaticMarkup(
      React.createElement(gateMod.FirstRunIdentityGate, {
        vaultLabel: 'Studio Vault',
        onComplete: () => {},
      }),
    );

    for (const testId of [
      'first-run-artist-name',
      'first-run-default-type',
      'first-run-default-media',
      'first-run-default-media-input',
      'first-run-default-city',
      'first-run-default-country',
      'first-run-default-copyright',
      'first-run-default-credit-line',
      'first-run-represented-galleries',
      'first-run-represented-galleries-input',
      'first-run-add-gallery',
    ]) {
      expect(freshHtml).toContain(`data-testid="${testId}"`);
    }

    expect(freshHtml).toContain(
      'Kept with this vault only; never written into your images.',
    );
    expect(freshHtml).not.toContain('data-testid="first-run-display-name"');
    expect(freshHtml).not.toContain('starts as');
    expect(freshHtml).not.toContain('can be changed any time in Settings');
    expect(freshHtml).not.toContain('data-testid="first-run-represented-gallery-chip"');

    const prefilledHtml = renderToStaticMarkup(
      React.createElement(gateMod.FirstRunIdentityGate, {
        vaultLabel: 'Studio Vault',
        initialArtistProfile: {
          artistName: 'Katarzyna Kobro',
          defaultTypes: ['work_on_paper'],
          defaultMedium: 'oil on canvas',
          defaultMedia: ['oil on canvas'],
          defaultCity: 'Warsaw',
          defaultCountry: 'Poland',
          defaultCopyright: '© Katarzyna Kobro, 2025',
          defaultCreditLine: '© {artist}, courtesy of {gallery}',
          representedGalleries: ['Galeria Iolas', 'Dwan'],
        },
        onComplete: () => {},
      }),
    );

    expect(prefilledHtml).toContain('value="Katarzyna Kobro"');
    expect(prefilledHtml).toContain('value="Work on paper"');
    expect(prefilledHtml).toContain('data-testid="first-run-default-media-chip"');
    expect(prefilledHtml).toContain('value="Warsaw"');
    expect(prefilledHtml).toContain('value="Poland"');
    expect(prefilledHtml).toContain('value="© Katarzyna Kobro, 2025"');
    expect(prefilledHtml).toContain('value="© {artist}, courtesy of {gallery}"');
    expect(prefilledHtml).toContain('data-testid="first-run-represented-gallery-chip"');
    expect(prefilledHtml).toContain('Galeria Iolas');
    expect(prefilledHtml).toContain('Dwan');
  });

  it('builds submit payloads via buildFirstRunSubmitPayload, omitting blank defaults and normalizing populated Q3 defaults', () => {
    const blankResult = gateMod.buildFirstRunSubmitPayload({
      role: 'curator',
      mainLanguage: 'en',
      secondLanguage: '',
      artistName: '  TEKA  ',
      defaultTypeText: '   ',
      mediumParts: [],
      mediumDraft: '   ',
      defaultCity: '  ',
      defaultCountry: '',
      defaultCopyright: ' ',
      defaultCreditLine: '',
      representedGalleries: [],
      galleryDraft: '   ',
    });

    expect(blankResult).toEqual({
      ok: true,
      input: {
        displayName: DEFAULT_USER_DISPLAY_NAME,
        role: 'curator',
        mainLanguage: 'en',
        secondLanguage: null,
      },
    });
    if (blankResult.ok) {
      expect('artistName' in blankResult.input).toBe(false);
      expect('defaultTypes' in blankResult.input).toBe(false);
      expect('defaultMedium' in blankResult.input).toBe(false);
      expect('defaultMedia' in blankResult.input).toBe(false);
      expect('defaultCity' in blankResult.input).toBe(false);
      expect('defaultCountry' in blankResult.input).toBe(false);
      expect('defaultCopyright' in blankResult.input).toBe(false);
      expect('defaultCreditLine' in blankResult.input).toBe(false);
      expect('representedGalleries' in blankResult.input).toBe(false);
    }

    const populatedResult = gateMod.buildFirstRunSubmitPayload({
      role: 'gallerist',
      mainLanguage: 'pl',
      secondLanguage: 'en',
      artistName: '  Ada   Nowak ',
      defaultTypeText: 'Work on paper',
      mediumParts: [{ role: 'material', text: 'oil' }],
      mediumDraft: 'on canvas',
      defaultCity: '  Warsaw  ',
      defaultCountry: '  Poland  ',
      defaultCopyright: '  © Ada Nowak, 2025  ',
      defaultCreditLine: '  © {artist}, courtesy of {venue}  ',
      representedGalleries: ['  Galeria   Iolas ', 'galeria iolas'],
      galleryDraft: '  Dwan Gallery  ',
    });

    expect(populatedResult).toEqual({
      ok: true,
      input: {
        displayName: DEFAULT_USER_DISPLAY_NAME,
        role: 'gallerist',
        mainLanguage: 'pl',
        secondLanguage: 'en',
        artistName: 'Ada   Nowak',
        defaultTypes: ['work_on_paper'],
        defaultMedium: 'oil on canvas',
        defaultMedia: ['oil on canvas'],
        defaultCity: 'Warsaw',
        defaultCountry: 'Poland',
        defaultCopyright: '© Ada Nowak, 2025',
        defaultCreditLine: '© {artist}, courtesy of {venue}',
        representedGalleries: ['Galeria Iolas', 'Dwan Gallery'],
      },
    });
  });

  it('refuses an artist profile without an artist name (artist name is never optional)', () => {
    const blank = gateMod.buildFirstRunSubmitPayload({
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: '',
      artistName: '   ',
      defaultTypeText: '',
      mediumParts: [],
      mediumDraft: '',
      defaultCity: '',
      defaultCountry: '',
      defaultCopyright: '',
      defaultCreditLine: '',
      representedGalleries: [],
      galleryDraft: '',
    });
    expect(blank.ok).toBe(false);
    const placeholder = gateMod.buildFirstRunSubmitPayload({
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: '',
      artistName: DEFAULT_USER_DISPLAY_NAME,
      defaultTypeText: '',
      mediumParts: [],
      mediumDraft: '',
      defaultCity: '',
      defaultCountry: '',
      defaultCopyright: '',
      defaultCreditLine: '',
      representedGalleries: [],
      galleryDraft: '',
    });
    expect(placeholder.ok).toBe(false);
    const named = gateMod.buildFirstRunSubmitPayload({
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: '',
      artistName: 'Ada Nowak',
      defaultTypeText: '',
      mediumParts: [],
      mediumDraft: '',
      defaultCity: '',
      defaultCountry: '',
      defaultCopyright: '',
      defaultCreditLine: '',
      representedGalleries: [],
      galleryDraft: '',
    });
    expect(named.ok).toBe(true);
  });

  it('captures interactive form edits (including galleries via button click, Enter key, and × removal) and persists them through ArchiveService.completeFirstRunIdentity', async () => {
    const dom = createFirstRunDomHarness();
    let root: Root | null = null;
    const capturedPayloads: CompleteFirstRunIdentityInput[] = [];

    const setInputValue = (testId: string, nextValue: string) => {
      const el = dom.container.querySelector(`[data-testid="${testId}"]`);
      expect(el).not.toBeNull();
      el!.focus();
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, nextValue);
      el!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    };

    const tmpRoot = createTempDir('teka-first-run-gap3-');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const stubExiftool = { close: async () => {} } as unknown as ExifToolEngine;
    const svc = new ArchiveService(platform, stubExiftool);

    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          React.createElement(gateMod.FirstRunIdentityGate, {
            vaultLabel: 'Studio Vault',
            onComplete: (payload) => {
              capturedPayloads.push(payload);
            },
          }),
        );
      });

      await act(async () => {
        setInputValue('first-run-artist-name', '  Katarzyna Kobro  ');
        setInputValue('first-run-default-type', 'Work on paper');
        setInputValue('first-run-default-city', '  Warsaw  ');
        setInputValue('first-run-default-country', '  Poland  ');
        setInputValue('first-run-default-copyright', '  © Katarzyna Kobro, 2025  ');
        setInputValue('first-run-default-credit-line', '  © {artist}, courtesy of {gallery}  ');
      });

      await act(async () => {
        setInputValue('first-run-default-media-input', 'oil');
      });
      await act(async () => {
        const mediaInput = dom.container.querySelector(
          '[data-testid="first-run-default-media-input"]',
        )!;
        mediaInput.dispatchEvent(
          new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
        );
      });
      await act(async () => {
        setInputValue('first-run-default-media-input', 'on canvas');
      });
      await act(async () => {
        const mediaInput = dom.container.querySelector(
          '[data-testid="first-run-default-media-input"]',
        )!;
        mediaInput.dispatchEvent(
          new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
        );
      });

      // Add 1st gallery via Add button click
      await act(async () => {
        setInputValue('first-run-represented-galleries-input', '  Galeria   Iolas  ');
      });
      await act(async () => {
        const addBtn = dom.container.querySelector('[data-testid="first-run-add-gallery"]')!;
        addBtn.click();
      });

      // Add 2nd gallery via Enter key (must not submit the form)
      await act(async () => {
        setInputValue('first-run-represented-galleries-input', 'Dwan');
      });
      await act(async () => {
        const galleryInput = dom.container.querySelector(
          '[data-testid="first-run-represented-galleries-input"]',
        )!;
        galleryInput.dispatchEvent(
          new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
        );
      });
      expect(capturedPayloads).toHaveLength(0);

      // Add 3rd gallery and remove it via its × button
      await act(async () => {
        setInputValue('first-run-represented-galleries-input', 'Temporary Gallery');
      });
      await act(async () => {
        dom.container.querySelector('[data-testid="first-run-add-gallery"]')!.click();
      });
      expect(
        dom.container.querySelectorAll('[data-testid="first-run-represented-gallery-chip"]'),
      ).toHaveLength(3);

      await act(async () => {
        const removeBtn = dom.container.querySelector(
          '[data-testid="first-run-remove-gallery-2"]',
        )!;
        removeBtn.click();
      });
      const galleryChips = dom.container.querySelectorAll(
        '[data-testid="first-run-represented-gallery-chip"]',
      );
      expect(galleryChips).toHaveLength(2);
      expect(galleryChips[0]?.textContent).toContain('Galeria Iolas');
      expect(galleryChips[1]?.textContent).toContain('Dwan');

      // Submit form via submit button click
      await act(async () => {
        dom.container.querySelector('[data-testid="first-run-submit"]')!.click();
      });

      expect(capturedPayloads).toHaveLength(1);
      const submitted = capturedPayloads[0]!;
      expect(submitted).toEqual({
        displayName: DEFAULT_USER_DISPLAY_NAME,
        role: 'artist',
        mainLanguage: 'en',
        secondLanguage: null,
        artistName: 'Katarzyna Kobro',
        defaultTypes: ['work_on_paper'],
        defaultMedium: 'oil on canvas',
        defaultMedia: ['oil on canvas'],
        defaultCity: 'Warsaw',
        defaultCountry: 'Poland',
        defaultCopyright: '© Katarzyna Kobro, 2025',
        defaultCreditLine: '© {artist}, courtesy of {gallery}',
        representedGalleries: ['Galeria Iolas', 'Dwan'],
      });

      await svc.addVault({ path: vaultDir, label: 'Studio Vault' });
      const status = svc.completeFirstRunIdentity(submitted);
      expect(status.profile.displayName).toBe(DEFAULT_USER_DISPLAY_NAME);
      expect(svc.getUserProfile().displayName).toBe(DEFAULT_USER_DISPLAY_NAME);

      const savedArtist = svc.getArtistProfile();
      expect(savedArtist.artistName).toBe('Katarzyna Kobro');
      expect(savedArtist.defaultTypes).toEqual(['work_on_paper']);
      expect(savedArtist.defaultMedium).toBe('oil on canvas');
      expect(savedArtist.defaultMedia).toEqual(['oil on canvas']);
      expect(savedArtist.defaultCity).toBe('Warsaw');
      expect(savedArtist.defaultCountry).toBe('Poland');
      expect(savedArtist.defaultCopyright).toBe('© Katarzyna Kobro, 2025');
      expect(savedArtist.defaultCreditLine).toBe('© {artist}, courtesy of {gallery}');
      expect(savedArtist.representedGalleries).toEqual(['Galeria Iolas', 'Dwan']);

      const storedProfile = JSON.parse(
        fs.readFileSync(path.join(vaultDir, '.teka', 'profile.json'), 'utf8'),
      ) as {
        displayName: string;
        artistProfile: ArtistProfile;
      };
      expect(storedProfile.displayName).toBe(DEFAULT_USER_DISPLAY_NAME);
      expect(storedProfile.artistProfile.artistName).toBe('Katarzyna Kobro');
      expect(storedProfile.artistProfile.defaultTypes).toEqual(['work_on_paper']);
      expect(storedProfile.artistProfile.defaultMedium).toBe('oil on canvas');
      expect(storedProfile.artistProfile.defaultMedia).toEqual(['oil on canvas']);
      expect(storedProfile.artistProfile.defaultCity).toBe('Warsaw');
      expect(storedProfile.artistProfile.defaultCountry).toBe('Poland');
      expect(storedProfile.artistProfile.defaultCopyright).toBe('© Katarzyna Kobro, 2025');
      expect(storedProfile.artistProfile.defaultCreditLine).toBe('© {artist}, courtesy of {gallery}');
      expect(storedProfile.artistProfile.representedGalleries).toEqual([
        'Galeria Iolas',
        'Dwan',
      ]);
    } finally {
      await act(async () => {
        root?.unmount();
      });
      dom.cleanup();
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  it('suggests gazetteer cities for Default City, pre-fills Default Country, and never overwrites a manual Country', async () => {
    const dom = createFirstRunDomHarness();
    (dom.win as unknown as { teka?: Record<string, unknown> }).teka = {
      searchCities: async (query: string, limit?: number) => searchCities(query, limit ?? 8),
      deriveCountryForCity: async (city: string) => countryForCity(city),
    };
    let root: Root | null = null;

    const setValue = (testId: string, nextValue: string) => {
      const el = dom.container.querySelector(`[data-testid="${testId}"]`);
      expect(el).not.toBeNull();
      el!.focus();
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, nextValue);
      el!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    };
    const chooseSuggestion = async (text: string) => {
      const item = dom.container
        .querySelectorAll('[data-testid="first-run-city-suggestion-item"]')
        .find((entry) => entry.textContent.includes(text));
      expect(item).toBeDefined();
      await act(async () => {
        item!.dispatchEvent(
          new dom.FakeEvent('mousedown', { bubbles: true, cancelable: true }),
        );
      });
    };
    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          React.createElement(gateMod.FirstRunIdentityGate, {
            vaultLabel: 'Studio Vault',
            onComplete: () => {},
          }),
        );
      });

      const cityInput = dom.container.querySelector('[data-testid="first-run-default-city"]')!;
      const countryInput = dom.container.querySelector(
        '[data-testid="first-run-default-country"]',
      )!;

      await act(async () => {
        setValue('first-run-default-city', 'Krak');
        await flush();
      });

      expect(
        dom.container.querySelectorAll('[data-testid="first-run-city-suggestion-item"]').length,
      ).toBeGreaterThan(0);
      await chooseSuggestion('Kraków');

      expect(cityInput.value).toBe('Kraków');
      expect(countryInput.value).toBe('Poland');
      expect(countryInput.getAttribute('data-autofilled')).toBe('true');
      expect(countryInput.style.color).toBe('var(--text-autofill)');

      await act(async () => {
        setValue('first-run-default-country', 'Germany');
      });
      expect(countryInput.value).toBe('Germany');
      expect(countryInput.getAttribute('data-autofilled')).toBeNull();

      await act(async () => {
        setValue('first-run-default-city', 'Ber');
        await flush();
      });
      await chooseSuggestion('Berlin');

      expect(cityInput.value).toBe('Berlin');
      expect(countryInput.value).toBe('Germany');
      expect(countryInput.getAttribute('data-autofilled')).toBeNull();

      await act(async () => {
        setValue('first-run-default-country', '');
      });
      expect(countryInput.value).toBe('');

      await act(async () => {
        setValue('first-run-default-city', 'Vien');
        await flush();
      });
      await chooseSuggestion('Vienna');

      expect(cityInput.value).toBe('Vienna');
      expect(countryInput.value).toBe('');
    } finally {
      await act(async () => {
        root?.unmount();
      });
      dom.cleanup();
    }
  });
});
