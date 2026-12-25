import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import {
  createDefaultPlatformAdapter,
  LinuxPosixAdapter,
  MacOsPlatformAdapter,
} from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 1: Profile & preferences storage in config directory (outside cache)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-prefs-config-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('resolves XDG_CONFIG_HOME / ~/.config/teka on Linux and ~/Library/Application Support/teka on macOS', () => {
    const prevXdgConfig = process.env.XDG_CONFIG_HOME;
    const prevXdgCache = process.env.XDG_CACHE_HOME;
    try {
      process.env.XDG_CONFIG_HOME = path.join(tmpRoot, 'xdg-cfg');
      process.env.XDG_CACHE_HOME = path.join(tmpRoot, 'xdg-cache');
      const linuxWithXdg = new LinuxPosixAdapter();
      expect(linuxWithXdg.getConfigBaseDir()).toBe(path.join(tmpRoot, 'xdg-cfg', 'teka'));
      expect(linuxWithXdg.getCacheBaseDir()).toBe(path.join(tmpRoot, 'xdg-cache', 'teka'));

      delete process.env.XDG_CONFIG_HOME;
      delete process.env.XDG_CACHE_HOME;
      const linuxDefault = new LinuxPosixAdapter();
      expect(linuxDefault.getConfigBaseDir()).toBe(path.join(os.homedir(), '.config', 'teka'));
      expect(linuxDefault.getCacheBaseDir()).toBe(path.join(os.homedir(), '.cache', 'teka'));

      const mac = new MacOsPlatformAdapter({}, null);
      expect(mac.getConfigBaseDir()).toBe(
        path.join(os.homedir(), 'Library', 'Application Support', 'teka'),
      );
      expect(mac.getCacheBaseDir()).toBe(path.join(os.homedir(), 'Library', 'Caches', 'teka'));
    } finally {
      if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prevXdgConfig;
      if (prevXdgCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevXdgCache;
    }
  });

  it('writes preferences strictly to config path on a fresh environment and writes nothing to cache path, while archives stay in cache', async () => {
    const cacheDir = path.join(tmpRoot, 'fresh-cache', 'teka');
    const configDir = path.join(tmpRoot, 'fresh-config', 'teka');
    const archiveDir = path.join(tmpRoot, 'fresh-archive');
    fs.mkdirSync(path.join(archiveDir, '2026', '26_brzeg_80x100cm'), { recursive: true });
    fs.writeFileSync(
      path.join(archiveDir, '2026', '26_brzeg_80x100cm', '26_brzeg_80x100cm_crop.jpg'),
      await makeJpegBuffer(120, 90),
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      svc.saveUserProfile({ displayName: 'Katarzyna Kobro', role: 'artist' });
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Olej na płótnie',
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: 'Warszawa',
        defaultCountry: 'Poland',
      });
      svc.saveExportDestination('csv', path.join(tmpRoot, 'exports'));
      const settings = svc.getAppSettings();
      svc.saveAppSettings({ ...settings, gridColumns: 5 });

      expect(fs.existsSync(path.join(configDir, 'preferences.json'))).toBe(true);
      expect(fs.existsSync(path.join(cacheDir, 'preferences.json'))).toBe(false);
      expect(fs.existsSync(cacheDir)).toBe(false);

      // Opening an archive keys the index by the vault's own id (D-113) under the app-data dir, with
      // thumbs/staging in the cache. The vault identity lands in the vault's own .teka/vault.json.
      await svc.addVault({ path: archiveDir, label: 'Main' });
      const { readVaultId } = await import('../../src/core/vault/vault-id');
      const vaultId = readVaultId(archiveDir);
      expect(vaultId).toMatch(/^[0-9a-f-]{36}$/);
      const cachePaths = resolveArchiveCachePaths(cacheDir, archiveDir, {
        dataBaseDir: configDir,
        vaultId,
      });
      expect(fs.existsSync(cachePaths.dbPath)).toBe(true);
      expect(fs.existsSync(path.join(configDir, 'archives'))).toBe(true);
      expect(fs.existsSync(path.join(configDir, 'archives', vaultId!))).toBe(true);
      expect(fs.existsSync(path.join(cacheDir, 'archives', vaultId!, 'thumbs'))).toBe(true);
      expect(fs.existsSync(path.join(cacheDir, 'preferences.json'))).toBe(false);
      expect(svc.getPreferencesPath()).toBe(path.join(configDir, 'preferences.json'));
    } finally {
      await svc.close();
    }
  });

  it('migrates legacy cache preferences.json to config once, preserves every key, removes legacy file, and logs once', async () => {
    const cacheDir = path.join(tmpRoot, 'mig-cache');
    const configDir = path.join(tmpRoot, 'mig-config');
    const vaultDir = path.join(tmpRoot, 'mig-vault');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    const legacyPayload = {
      lastArchivePath: vaultDir,
      userProfile: { displayName: 'Katarzyna Kobro', role: 'gallerist' },
      artistProfile: {
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Tempera',
        defaultCopyright: '© K. Kobro',
        defaultCity: 'Kraków',
        defaultCountry: 'Poland',
      },
      vaults: [{ id: 'v_mig1', path: vaultDir, label: 'Repassage', artistName: 'Katarzyna Kobro' }],
      activeVaultId: 'v_mig1',
      exportDestinations: { csv: '/tmp/csv-out' },
      appSettings: {
        artworkFilenameTemplate: '',
        exhibitionFilenameTemplate: '',
        folderStructurePreset: 'default_yy',
        showStackIndicators: true,
        jpegLongEdge: 2800,
        enableTpdfDither: true,
        gridColumns: 6,
        exportPacks: [
          {
            slug: 'website',
            label: 'Website',
            destinations: ['website'],
            includeTexts: true,
            format: 'folder',
          },
        ],
      },
    };

    const legacyPath = path.join(cacheDir, 'preferences.json');
    const configPath = path.join(configDir, 'preferences.json');
    fs.writeFileSync(legacyPath, JSON.stringify(legacyPayload, null, 2), 'utf8');

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      expect(svc.getUserProfile()).toEqual(legacyPayload.userProfile);
      expect(svc.getArtistProfile()).toMatchObject({
        ...legacyPayload.artistProfile,
        defaultMedium: 'tempera',
        defaultMedia: ['tempera'],
        defaultMediumParts: [{ role: 'material', text: 'tempera' }],
        defaultTypes: [],
      });
      expect(svc.getVaultState()).toEqual({
        vaults: legacyPayload.vaults,
        activeVaultId: legacyPayload.activeVaultId,
      });
      expect(svc.getExportDestinations()).toEqual(legacyPayload.exportDestinations);
      expect(svc.getAppSettings().gridColumns).toBe(6);
      expect(svc.getLastArchivePath()).toBe(vaultDir);

      expect(fs.existsSync(configPath)).toBe(true);
      expect(fs.existsSync(legacyPath)).toBe(false);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(legacyPayload);
      expect(infoSpy).toHaveBeenCalledTimes(1);
    } finally {
      infoSpy.mockRestore();
      await svc.close();
    }
  });

  it('keeps config preferences and leaves legacy cache file untouched when both exist', async () => {
    const cacheDir = path.join(tmpRoot, 'both-cache');
    const configDir = path.join(tmpRoot, 'both-config');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });

    const legacyRaw = JSON.stringify(
      {
        userProfile: { displayName: 'Legacy User', role: 'artist' },
        appSettings: { gridColumns: 2 },
      },
      null,
      2,
    );
    const configPayload = {
      userProfile: { displayName: 'Config User', role: 'gallerist' },
      appSettings: { gridColumns: 7 },
    };

    const legacyPath = path.join(cacheDir, 'preferences.json');
    const configPath = path.join(configDir, 'preferences.json');
    fs.writeFileSync(legacyPath, legacyRaw, 'utf8');
    fs.writeFileSync(configPath, JSON.stringify(configPayload, null, 2), 'utf8');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      expect(svc.getUserProfile()).toEqual({ displayName: 'Config User', role: 'gallerist' });
      expect(svc.getAppSettings().gridColumns).toBe(7);
      // Legacy file must remain untouched (no deletion, no merge)
      expect(fs.existsSync(legacyPath)).toBe(true);
      expect(fs.readFileSync(legacyPath, 'utf8')).toBe(legacyRaw);
    } finally {
      await svc.close();
    }
  });
});
