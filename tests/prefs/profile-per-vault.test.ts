import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { ALL_TEKA_PROPERTIES, TEKA_PROPERTIES } from '../../src/core/metadata/namespace';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { readVaultProfile, vaultProfilePath } from '../../src/core/profile/vault-profile';
import {
  ALLOWED_PROFILE_ROLES,
  DEFAULT_USER_DISPLAY_NAME,
  PROFILE_ROLE_LABELS,
  normalizeRepresentedGalleries,
  validateFirstRunIdentity,
} from '../../src/shared/profile';
import type { ArtistProfile, UserProfile, UserRole } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeStubExiftool(): ExifToolEngine {
  return { close: async () => {} } as unknown as ExifToolEngine;
}

function makeNonEmptyVault(dir: string): void {
  fs.mkdirSync(path.join(dir, '2025'), { recursive: true });
  fs.writeFileSync(path.join(dir, '2025', 'notes.txt'), 'placeholder artwork note\n', 'utf8');
}

describe('P5-2: Vault-scoped profile and first-run identity', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p5-2-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('stores vault profile in <vault>/.teka/profile.json, keeps app settings local, isolates vaults, and travels with a copied vault', async () => {
    const cacheDir = path.join(tmpRoot, 'travel-cache');
    const configDir = path.join(tmpRoot, 'travel-config');
    const vaultA = path.join(tmpRoot, 'vault-a');
    const vaultB = path.join(tmpRoot, 'vault-b');
    const vaultACopy = path.join(tmpRoot, 'vault-a-moved');
    makeNonEmptyVault(vaultA);
    makeNonEmptyVault(vaultB);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
      expect(addedA.identityStatus?.isEmptyVault).toBe(false);

      svc.saveUserProfile({ displayName: 'Katarzyna Kobro', role: 'artist' });
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Oil on linen',
        defaultMedia: ['Oil on linen'],
        defaultTypes: ['painting'],
        defaultPhotographer: 'Studio Photo',
        defaultCreditLine: '© Katarzyna Kobro',
        defaultCopyright: '© 2026 Katarzyna Kobro',
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
      });
      const baseSettings = svc.getAppSettings();
      svc.saveAppSettings({ ...baseSettings, gridColumns: 5 });

      const profilePathA = vaultProfilePath(vaultA);
      expect(fs.existsSync(profilePathA)).toBe(true);
      const rawA = JSON.parse(fs.readFileSync(profilePathA, 'utf8')) as Record<string, unknown>;
      expect(rawA.displayName).toBe('Katarzyna Kobro');
      expect(rawA.role).toBe('artist');
      expect((rawA.artistProfile as Record<string, unknown>).defaultCity).toBe('Warszawa');
      expect(rawA.appSettings).toBeUndefined();
      expect(rawA.vaults).toBeUndefined();
      expect(rawA.activeVaultId).toBeUndefined();
      expect(rawA.lastArchivePath).toBeUndefined();
      expect(rawA.exportDestinations).toBeUndefined();

      const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
      svc.saveUserProfile({ displayName: 'Iolas Gallery', role: 'gallerist' });
      svc.saveArtistProfile({
        artistName: 'Jan Kowalski',
        defaultMedium: 'Sculpture',
        defaultMedia: ['Sculpture'],
        defaultTypes: ['sculpture'],
        defaultCopyright: '',
        defaultCity: 'Kraków',
        defaultCountry: 'Poland',
      });

      expect(svc.getUserProfile()).toEqual({ displayName: 'Iolas Gallery', role: 'gallerist' });
      expect(svc.getArtistProfile().defaultCity).toBe('Kraków');
      expect(svc.getAppSettings().gridColumns).toBe(5);

      await svc.switchVault(addedA.vault.id);
      expect(svc.getUserProfile()).toEqual({ displayName: 'Katarzyna Kobro', role: 'artist' });
      expect(svc.getArtistProfile().defaultCity).toBe('Warszawa');
      expect(svc.getArtistProfile().defaultPhotographer).toBe('Studio Photo');
      expect(svc.getAppSettings().gridColumns).toBe(5);

      await svc.switchVault(addedB.vault.id);
      expect(svc.getUserProfile()).toEqual({ displayName: 'Iolas Gallery', role: 'gallerist' });
      expect(svc.getArtistProfile().artistName).toBe('Jan Kowalski');
    } finally {
      await svc.close();
    }

    // Copy Vault A to a completely new machine/config environment with no preferences.json.
    fs.cpSync(vaultA, vaultACopy, { recursive: true });
    const freshPlatform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'fresh-machine-cache'),
      configBaseDirOverride: path.join(tmpRoot, 'fresh-machine-config'),
    });
    const freshSvc = new ArchiveService(freshPlatform, makeStubExiftool());
    try {
      const res = await freshSvc.addVault({ path: vaultACopy, label: 'Moved Vault A' });
      expect(res.identityStatus).toMatchObject({
        hasVaultProfile: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
      });
      expect(freshSvc.getUserProfile()).toEqual({ displayName: 'Katarzyna Kobro', role: 'artist' });
      expect(freshSvc.getArtistProfile()).toMatchObject({
        artistName: 'Katarzyna Kobro',
        defaultCity: 'Warszawa',
        defaultPhotographer: 'Studio Photo',
        defaultCreditLine: '© Katarzyna Kobro',
      });
    } finally {
      await freshSvc.close();
    }
  });

  it('migrates legacy app-wide singleton profile to vault once without deleting old keys', async () => {
    const cacheDir = path.join(tmpRoot, 'mig-cache');
    const configDir = path.join(tmpRoot, 'mig-config');
    const vaultDir = path.join(tmpRoot, 'mig-vault');
    fs.mkdirSync(configDir, { recursive: true });
    makeNonEmptyVault(vaultDir);

    const prefsPath = path.join(configDir, 'preferences.json');
    const legacyPrefs = {
      lastArchivePath: vaultDir,
      userProfile: { displayName: 'Legacy User', role: 'gallerist' },
      artistProfile: {
        artistName: 'Legacy Artist',
        defaultMedium: 'Acrylic on paper',
        defaultCopyright: '© Legacy Artist',
        defaultCity: 'Gdańsk',
        defaultCountry: 'Poland',
      },
      appSettings: { gridColumns: 6, jpegLongEdge: 2600 },
      exportDestinations: { csv: path.join(tmpRoot, 'exports') },
    };
    fs.writeFileSync(prefsPath, JSON.stringify(legacyPrefs, null, 2), 'utf8');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const res = await svc.addVault({ path: vaultDir, label: 'Legacy Vault' });
      expect(res.identityStatus?.hasVaultProfile).toBe(true);
      expect(res.identityStatus?.needsFirstRunIdentity).toBe(false);
      expect(svc.getUserProfile()).toEqual({ displayName: 'Legacy User', role: 'gallerist' });
      expect(svc.getArtistProfile().defaultCity).toBe('Gdańsk');

      const vaultFile = JSON.parse(
        fs.readFileSync(vaultProfilePath(vaultDir), 'utf8'),
      ) as Record<string, unknown>;
      expect(vaultFile.displayName).toBe('Legacy User');
      expect(vaultFile.role).toBe('gallerist');
      expect(vaultFile.appSettings).toBeUndefined();
      expect(vaultFile.exportDestinations).toBeUndefined();

      // Legacy keys in preferences.json must remain intact (never deleted).
      const prefsAfter = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as Record<string, unknown>;
      expect(prefsAfter.userProfile).toEqual(legacyPrefs.userProfile);
      expect((prefsAfter.artistProfile as Record<string, unknown>).defaultCity).toBe('Gdańsk');
    } finally {
      await svc.close();
    }

    // Mutate legacy singleton afterwards and reopen: migration must not overwrite .teka/profile.json.
    const modifiedPrefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as Record<string, unknown>;
    modifiedPrefs.userProfile = { displayName: 'Changed Legacy Name', role: 'artist' };
    fs.writeFileSync(prefsPath, JSON.stringify(modifiedPrefs, null, 2), 'utf8');

    const svc2 = new ArchiveService(platform, makeStubExiftool());
    try {
      await svc2.openArchive(vaultDir);
      expect(svc2.getUserProfile()).toEqual({ displayName: 'Legacy User', role: 'gallerist' });
    } finally {
      await svc2.close();
    }
  });

  it('requires first-run identity when choosing an empty vault and suppresses it once completed', async () => {
    const cacheDir = path.join(tmpRoot, 'empty-cache');
    const configDir = path.join(tmpRoot, 'empty-config');
    const emptyVault = path.join(tmpRoot, 'brand-new-empty-vault');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(emptyVault, { recursive: true });

    // Even when legacy global preferences exist, a brand-new empty vault asks for identity first.
    const prefsPath = path.join(configDir, 'preferences.json');
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({
        userProfile: { displayName: 'Prior Local User', role: 'artist' },
        artistProfile: { artistName: 'Prior Artist', defaultCity: 'Poznań' },
      }),
      'utf8',
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const opened = await svc.addVault({ path: emptyVault, label: 'Empty Vault' });
      expect(opened.identityStatus).toMatchObject({
        hasVaultProfile: false,
        isEmptyVault: true,
        needsFirstRunIdentity: true,
      });
      expect(fs.existsSync(vaultProfilePath(emptyVault))).toBe(false);

      expect(() =>
        svc.completeFirstRunIdentity({
          displayName: 'Ada Nowak',
          role: 'admin' as unknown as UserRole,
        }),
      ).toThrow(/Artist, Curator or Gallerist/i);
      expect(fs.existsSync(vaultProfilePath(emptyVault))).toBe(false);

      const completed = svc.completeFirstRunIdentity({
        displayName: '  Ada Nowak  ',
        role: 'gallerist',
      });
      expect(completed).toMatchObject({
        hasVaultProfile: true,
        isEmptyVault: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'Ada Nowak', role: 'gallerist' },
      });
      expect(fs.existsSync(vaultProfilePath(emptyVault))).toBe(true);
      expect(svc.getUserProfile()).toEqual({ displayName: 'Ada Nowak', role: 'gallerist' });

      // Legacy keys in preferences.json must remain untouched.
      const prefsAfter = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as {
        userProfile: UserProfile;
      };
      expect(prefsAfter.userProfile).toEqual({ displayName: 'Prior Local User', role: 'artist' });
    } finally {
      await svc.close();
    }

    // Reopening the still-empty vault must go straight to Browse (needsFirstRunIdentity === false).
    const svcReopened = new ArchiveService(platform, makeStubExiftool());
    try {
      const reopened = await svcReopened.addVault({ path: emptyVault, label: 'Empty Vault' });
      expect(reopened.identityStatus).toMatchObject({
        hasVaultProfile: true,
        isEmptyVault: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'Ada Nowak', role: 'gallerist' },
      });
    } finally {
      await svcReopened.close();
    }
  });

  it('trims displayName and normalizes invalid role from global preferences before and after opening an empty vault', async () => {
    const cacheDir = path.join(tmpRoot, 'norm-cache');
    const configDir = path.join(tmpRoot, 'norm-config');
    const vaultDir = path.join(tmpRoot, 'norm-empty-vault');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    fs.writeFileSync(
      path.join(configDir, 'preferences.json'),
      JSON.stringify({
        userProfile: { displayName: '  Katarzyna Kobro  ', role: 'archivist' },
      }),
      'utf8',
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      expect(svc.getUserProfile()).toEqual({ displayName: 'Katarzyna Kobro', role: 'artist' });

      await svc.addVault({ path: vaultDir, label: 'Trimmed Vault' });
      expect(svc.getVaultIdentityStatus().profile).toEqual({
        displayName: 'Katarzyna Kobro',
        role: 'artist',
      });
    } finally {
      await svc.close();
    }
  });

  it('defaults a fresh vault display name to TEKA and lets it change in Settings without a lock (D-141)', async () => {
    const cacheDir = path.join(tmpRoot, 'teka-default-cache');
    const configDir = path.join(tmpRoot, 'teka-default-config');
    const vaultDir = path.join(tmpRoot, 'teka-default-empty-vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const opened = await svc.addVault({ path: vaultDir, label: 'Fresh Vault' });
      expect(opened.identityStatus?.needsFirstRunIdentity).toBe(true);
      expect(opened.identityStatus?.profile).toEqual({ displayName: 'TEKA', role: 'artist' });
      expect(svc.getVaultIdentityStatus().profile.displayName).toBe('TEKA');

      const completed = svc.completeFirstRunIdentity({ displayName: 'TEKA', role: 'artist' });
      expect(completed.needsFirstRunIdentity).toBe(false);
      expect(svc.getUserProfile()).toEqual({ displayName: 'TEKA', role: 'artist' });

      // Settings may change the label at any time afterwards.
      const renamed = svc.saveUserProfile({ displayName: 'Katarzyna Kobro', role: 'artist' });
      expect(renamed.displayName).toBe('Katarzyna Kobro');
      expect(svc.getUserProfile()).toEqual({ displayName: 'Katarzyna Kobro', role: 'artist' });
    } finally {
      await svc.close();
    }
  });

  it('resolves a blank display name to the TEKA placeholder on a fresh vault without seeding artistName', async () => {
    const cacheDir = path.join(tmpRoot, 'blank-name-cache');
    const configDir = path.join(tmpRoot, 'blank-name-config');
    const vaultDir = path.join(tmpRoot, 'blank-name-empty-vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const opened = await svc.addVault({ path: vaultDir, label: 'Blank Name Vault' });
      expect(opened.identityStatus?.needsFirstRunIdentity).toBe(true);
      expect(fs.existsSync(vaultProfilePath(vaultDir))).toBe(false);

      const completed = svc.completeFirstRunIdentity({ displayName: '   ', role: 'artist' });
      expect(completed).toMatchObject({
        hasVaultProfile: true,
        isEmptyVault: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'TEKA', role: 'artist' },
      });
      expect(fs.existsSync(vaultProfilePath(vaultDir))).toBe(true);
      const storedProfile = JSON.parse(fs.readFileSync(vaultProfilePath(vaultDir), 'utf8')) as {
        artistProfile: { artistName: string };
      };
      expect(storedProfile.artistProfile.artistName).toBe('');
    } finally {
      await svc.close();
    }
  });
});

describe('P5-2: Role validation and FirstRunIdentityGate SSR', () => {
  let server: ViteDevServer;
  let gateMod: {
    FirstRunIdentityGate: React.FC<{
      vaultLabel: string;
      initialProfile?: UserProfile;
      onComplete: (profile: UserProfile) => Promise<void> | void;
    }>;
  };

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    gateMod = (await server.ssrLoadModule(
      '/src/renderer/components/FirstRunIdentityGate.tsx',
    )) as typeof gateMod;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('enforces Artist, Curator and Gallerist as the exact allowed roles', () => {
    expect(ALLOWED_PROFILE_ROLES).toEqual(['artist', 'curator', 'gallerist']);
    expect(PROFILE_ROLE_LABELS).toEqual({
      artist: 'Artist',
      curator: 'Curator',
      gallerist: 'Gallerist',
    });
    expect(validateFirstRunIdentity({ displayName: '', role: 'artist' })).toEqual({
      ok: true,
      profile: { displayName: 'TEKA', role: 'artist' },
    });
    expect(validateFirstRunIdentity({ displayName: 'Katarzyna', role: 'admin' })).toEqual({
      ok: false,
      error: 'Choose Artist, Curator or Gallerist.',
    });
    expect(validateFirstRunIdentity({ displayName: '  Katarzyna  ', role: 'gallerist' })).toEqual({
      ok: true,
      profile: { displayName: 'Katarzyna', role: 'gallerist' },
    });
  });

  it('renders FirstRunIdentityGate with Artist/Curator/Gallerist buttons only, and Continue to Browse', () => {
    const html = renderToStaticMarkup(
      React.createElement(gateMod.FirstRunIdentityGate, {
        vaultLabel: 'Studio Archive',
        initialProfile: { displayName: '', role: 'artist' },
        onComplete: () => {},
      }),
    );

    expect(html).toContain('data-testid="first-run-identity-gate"');
    expect(html).toContain('Studio Archive');
    // First run no longer asks for a display name.
    expect(html).not.toContain('data-testid="first-run-display-name"');
    expect(html).toContain('data-testid="first-run-role-artist"');
    expect(html).toContain('data-testid="first-run-role-gallerist"');
    expect(html).toContain('>Artist<');
    expect(html).toContain('>Gallerist<');
    expect(html).toContain('data-testid="first-run-submit"');
    expect(html).toContain('Continue to Browse');

    const roleButtons = html.match(/data-testid="first-run-role-[^"]+"/g) ?? [];
    expect(roleButtons).toEqual([
      'data-testid="first-run-role-artist"',
      'data-testid="first-run-role-curator"',
      'data-testid="first-run-role-gallerist"',
    ]);
  });
});

describe('GAP-2: Represented galleries and first-run Q3 archive defaults', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-gap2-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('normalizes representedGalleries (trim, whitespace collapse, NFC, case-insensitive dedupe, non-strings)', () => {
    expect(normalizeRepresentedGalleries(undefined)).toEqual([]);
    expect(normalizeRepresentedGalleries(null)).toEqual([]);
    expect(normalizeRepresentedGalleries('Iolas Gallery')).toEqual([]);
    expect(normalizeRepresentedGalleries({ 0: 'Iolas Gallery' })).toEqual([]);

    const dirtyInput: unknown[] = [
      '',
      '   ',
      '\t\n',
      null,
      undefined,
      42,
      { name: 'Ignored' },
      ['Nested'],
      '  Iolas   Gallery  ',
      'iolas gallery',
      'Dwan',
      'IOLAS\t\tGALLERY',
      '  Galerie   E\u0301toile ',
      'galerie \u00e9toile',
      'Alfred\u0020\u0020Schmela',
    ];
    expect(normalizeRepresentedGalleries(dirtyInput)).toEqual([
      'Iolas Gallery',
      'Dwan',
      'Galerie \u00c9toile',
      'Alfred Schmela',
    ]);
  });

  it('validates first-run identity with optional Q3 archive defaults without displayName and omits archiveDefaults when absent', () => {
    const omitted = validateFirstRunIdentity({ role: 'gallerist' });
    expect(omitted).toEqual({
      ok: true,
      profile: { displayName: DEFAULT_USER_DISPLAY_NAME, role: 'gallerist' },
    });
    expect('archiveDefaults' in omitted).toBe(false);

    const omittedWithName = validateFirstRunIdentity({ displayName: '  Ada  ', role: 'artist' });
    expect(omittedWithName).toEqual({
      ok: true,
      profile: { displayName: 'Ada', role: 'artist' },
    });
    expect('archiveDefaults' in omittedWithName).toBe(false);

    const withDefaults = validateFirstRunIdentity({
      role: 'artist',
      artistName: '  Katarzyna\u0020Kobro  ',
      defaultTypes: ['  painting ', 'Painting', 'sculpture'],
      defaultMedia: ['  Oil on linen ', 'oil on linen'],
      defaultMedium: '  Oil on linen ',
      defaultCity: '  Warszawa ',
      defaultCountry: ' Poland ',
      defaultCopyright: ' © 2026 Katarzyna Kobro ',
      defaultCreditLine: ' © Katarzyna Kobro ',
      defaultPhotographer: ' Studio Photo ',
      representedGalleries: ['  Iolas   Gallery ', 'iolas gallery', '', 'Galerie E\u0301toile'],
    });
    expect(withDefaults).toEqual({
      ok: true,
      profile: { displayName: DEFAULT_USER_DISPLAY_NAME, role: 'artist' },
      archiveDefaults: {
        artistName: 'Katarzyna Kobro',
        defaultTypes: ['painting', 'sculpture'],
        defaultMedia: ['Oil on linen'],
        defaultMedium: 'Oil on linen',
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
        defaultCopyright: '© 2026 Katarzyna Kobro',
        defaultCreditLine: '© Katarzyna Kobro',
        defaultPhotographer: 'Studio Photo',
        representedGalleries: ['Iolas Gallery', 'Galerie \u00c9toile'],
      },
    });

    const explicitEmpty = validateFirstRunIdentity({
      role: 'artist',
      defaultCreditLine: '',
      representedGalleries: [],
    });
    expect(explicitEmpty).toEqual({
      ok: true,
      profile: { displayName: DEFAULT_USER_DISPLAY_NAME, role: 'artist' },
      archiveDefaults: {
        defaultCreditLine: '',
        representedGalleries: [],
      },
    });
  });

  it('persists representedGalleries per vault, defaults to [] when absent, normalizes dirty JSON on read, and stays out of TEKA_PROPERTIES', async () => {
    expect(TEKA_PROPERTIES as readonly string[]).not.toContain('representedGalleries');
    expect(TEKA_PROPERTIES as readonly string[]).not.toContain('RepresentedGalleries');
    expect(ALL_TEKA_PROPERTIES as readonly string[]).not.toContain('representedGalleries');
    expect(ALL_TEKA_PROPERTIES as readonly string[]).not.toContain('RepresentedGalleries');

    const cacheDir = path.join(tmpRoot, 'galleries-cache');
    const configDir = path.join(tmpRoot, 'galleries-config');
    const vaultA = path.join(tmpRoot, 'galleries-vault-a');
    const vaultB = path.join(tmpRoot, 'galleries-vault-b');
    makeNonEmptyVault(vaultA);
    makeNonEmptyVault(vaultB);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
      svc.saveUserProfile({ displayName: 'Katarzyna Kobro', role: 'artist' });
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Oil on canvas',
        defaultCopyright: '',
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
        representedGalleries: ['  Iolas   Gallery ', 'iolas gallery', 'Dwan'],
      });

      const rawA = JSON.parse(fs.readFileSync(vaultProfilePath(vaultA), 'utf8')) as {
        artistProfile: { representedGalleries?: unknown };
      };
      expect(rawA.artistProfile.representedGalleries).toEqual(['Iolas Gallery', 'Dwan']);

      const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
      // Write a profile on Vault B without representedGalleries to verify absent defaults to [].
      const profileBPath = vaultProfilePath(vaultB);
      fs.mkdirSync(path.dirname(profileBPath), { recursive: true });
      fs.writeFileSync(
        profileBPath,
        JSON.stringify(
          {
            schemaVersion: 2,
            displayName: 'Galeria B',
            role: 'gallerist',
            mainLanguage: 'en',
            secondLanguage: null,
            artistProfile: {
              artistName: 'Jan Kowalski',
              defaultMedium: 'Bronze',
              defaultCopyright: '',
              defaultCity: 'Kraków',
              defaultCountry: 'Poland',
            },
          },
          null,
          2,
        ),
        'utf8',
      );

      await svc.switchVault(addedB.vault.id);
      const fallbackArtist = svc.getArtistProfile();
      expect(fallbackArtist.representedGalleries).toEqual([]);
      expect(readVaultProfile(vaultB, fallbackArtist)?.artistProfile.representedGalleries).toEqual([]);

      await svc.switchVault(addedA.vault.id);
      expect(svc.getArtistProfile().representedGalleries).toEqual(['Iolas Gallery', 'Dwan']);

      // Overwrite Vault A's profile.json with dirty/duplicate galleries and verify normalization on read.
      const dirtyProfileA = JSON.parse(fs.readFileSync(vaultProfilePath(vaultA), 'utf8')) as {
        artistProfile: Record<string, unknown>;
      };
      dirtyProfileA.artistProfile.representedGalleries = [
        '',
        123,
        '  Galerie   E\u0301toile ',
        'GALERIE \u00c9TOILE',
        '  Alfred  Schmela ',
        null,
      ];
      fs.writeFileSync(vaultProfilePath(vaultA), JSON.stringify(dirtyProfileA, null, 2), 'utf8');

      const readBack = readVaultProfile(vaultA, fallbackArtist);
      expect(readBack?.artistProfile.representedGalleries).toEqual([
        'Galerie \u00c9toile',
        'Alfred Schmela',
      ]);
      expect(svc.getArtistProfile().representedGalleries).toEqual([
        'Galerie \u00c9toile',
        'Alfred Schmela',
      ]);
    } finally {
      await svc.close();
    }
  });

  it('ArchiveService.completeFirstRunIdentity persists Q3 archive defaults without displayName, syncs ingest defaults, and survives reopen', async () => {
    const cacheDir = path.join(tmpRoot, 'q3-cache');
    const configDir = path.join(tmpRoot, 'q3-config');
    const vaultDir = path.join(tmpRoot, 'q3-vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      const opened = await svc.addVault({ path: vaultDir, label: 'Q3 Vault' });
      expect(opened.identityStatus?.needsFirstRunIdentity).toBe(true);

      const completed = svc.completeFirstRunIdentity({
        role: 'artist',
        artistName: '  Katarzyna Kobro  ',
        defaultTypes: ['painting', 'Painting', 'drawing'],
        defaultMedia: ['Oil on linen'],
        defaultMedium: 'Oil on linen',
        defaultCity: '  Warszawa ',
        defaultCountry: ' Poland ',
        defaultCopyright: ' © 2026 Katarzyna Kobro ',
        defaultCreditLine: ' Courtesy of Iolas Gallery ',
        defaultPhotographer: ' Studio Photo ',
        representedGalleries: ['  Iolas   Gallery ', 'iolas gallery', 'Dwan'],
      });
      expect(completed).toMatchObject({
        hasVaultProfile: true,
        needsFirstRunIdentity: false,
        profile: { displayName: DEFAULT_USER_DISPLAY_NAME, role: 'artist' },
      });

      const stored = JSON.parse(fs.readFileSync(vaultProfilePath(vaultDir), 'utf8')) as {
        displayName: string;
        role: string;
        artistProfile: ArtistProfile;
      };
      expect(stored.displayName).toBe(DEFAULT_USER_DISPLAY_NAME);
      expect(stored.role).toBe('artist');
      expect(stored.artistProfile).toMatchObject({
        artistName: 'Katarzyna Kobro',
        defaultTypes: ['painting', 'drawing'],
        defaultMedium: 'oil on linen',
        defaultMedia: ['oil on linen'],
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
        defaultCopyright: '© 2026 Katarzyna Kobro',
        defaultCreditLine: 'Courtesy of Iolas Gallery',
        defaultCreditTemplate: 'Courtesy of Iolas Gallery',
        defaultPhotographer: 'Studio Photo',
        representedGalleries: ['Iolas Gallery', 'Dwan'],
      });

      expect(svc.getArtistProfile()).toMatchObject({
        artistName: 'Katarzyna Kobro',
        defaultTypes: ['painting', 'drawing'],
        defaultMedium: 'oil on linen',
        defaultMedia: ['oil on linen'],
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
        defaultCopyright: '© 2026 Katarzyna Kobro',
        defaultCreditLine: 'Courtesy of Iolas Gallery',
        defaultPhotographer: 'Studio Photo',
        representedGalleries: ['Iolas Gallery', 'Dwan'],
      });

      expect(svc.getIngestDefaults()).toMatchObject({
        defaultMedia: ['oil on linen'],
        defaultTypes: ['painting', 'drawing'],
        defaultCreditLine: 'Courtesy of Iolas Gallery',
        defaultPhotographer: 'Studio Photo',
      });
    } finally {
      await svc.close();
    }

    // Reopen vault in a fresh ArchiveService instance and confirm persistence.
    const svcReopened = new ArchiveService(platform, makeStubExiftool());
    try {
      const reopened = await svcReopened.addVault({ path: vaultDir, label: 'Q3 Vault' });
      expect(reopened.identityStatus?.needsFirstRunIdentity).toBe(false);
      expect(svcReopened.getArtistProfile()).toMatchObject({
        artistName: 'Katarzyna Kobro',
        defaultTypes: ['painting', 'drawing'],
        defaultMedium: 'oil on linen',
        defaultMedia: ['oil on linen'],
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
        defaultCopyright: '© 2026 Katarzyna Kobro',
        defaultCreditLine: 'Courtesy of Iolas Gallery',
        defaultPhotographer: 'Studio Photo',
        representedGalleries: ['Iolas Gallery', 'Dwan'],
      });
      expect(svcReopened.getIngestDefaults()).toMatchObject({
        defaultMedia: ['oil on linen'],
        defaultTypes: ['painting', 'drawing'],
        defaultCreditLine: 'Courtesy of Iolas Gallery',
        defaultPhotographer: 'Studio Photo',
      });
    } finally {
      await svcReopened.close();
    }
  });

  it('ArchiveService.completeFirstRunIdentity preserves explicit empty credit/galleries, supports defaultMedium alone, and strips TEKA artistName across reopen', async () => {
    const cacheDir = path.join(tmpRoot, 'q3-edge-cache');
    const configDir = path.join(tmpRoot, 'q3-edge-config');
    const vaultDir = path.join(tmpRoot, 'q3-edge-vault');
    fs.mkdirSync(vaultDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, makeStubExiftool());
    try {
      await svc.addVault({ path: vaultDir, label: 'Q3 Edge Vault' });
      svc.completeFirstRunIdentity({
        role: 'artist',
        artistName: DEFAULT_USER_DISPLAY_NAME,
        defaultMedium: 'Acrylic on paper',
        defaultTypes: ['painting'],
        defaultCreditLine: '',
        defaultPhotographer: 'Doc Studio',
        representedGalleries: [],
      });

      const stored = JSON.parse(fs.readFileSync(vaultProfilePath(vaultDir), 'utf8')) as {
        artistProfile: ArtistProfile;
      };
      expect(stored.artistProfile.artistName).toBe('');
      expect(stored.artistProfile.defaultMedium).toBe('acrylic on paper');
      expect(stored.artistProfile.defaultMedia).toEqual(['acrylic on paper']);
      expect(stored.artistProfile.defaultCreditLine).toBe('');
      expect(stored.artistProfile.representedGalleries).toEqual([]);

      expect(svc.getArtistProfile()).toMatchObject({
        artistName: '',
        defaultMedium: 'acrylic on paper',
        defaultMedia: ['acrylic on paper'],
        defaultTypes: ['painting'],
        defaultCreditLine: '',
        defaultPhotographer: 'Doc Studio',
        representedGalleries: [],
      });
      expect(svc.getIngestDefaults()).toMatchObject({
        defaultMedia: ['acrylic on paper'],
        defaultTypes: ['painting'],
        defaultCreditLine: '',
        defaultPhotographer: 'Doc Studio',
      });
    } finally {
      await svc.close();
    }

    const svcReopened = new ArchiveService(platform, makeStubExiftool());
    try {
      await svcReopened.addVault({ path: vaultDir, label: 'Q3 Edge Vault' });
      expect(svcReopened.getArtistProfile()).toMatchObject({
        artistName: '',
        defaultMedium: 'acrylic on paper',
        defaultMedia: ['acrylic on paper'],
        defaultTypes: ['painting'],
        defaultCreditLine: '',
        defaultPhotographer: 'Doc Studio',
        representedGalleries: [],
      });
      expect(svcReopened.getIngestDefaults()).toMatchObject({
        defaultMedia: ['acrylic on paper'],
        defaultTypes: ['painting'],
        defaultCreditLine: '',
        defaultPhotographer: 'Doc Studio',
      });
    } finally {
      await svcReopened.close();
    }
  });
});
