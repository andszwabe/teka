import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('Phase 2 Task 1: User profile persistence & migration', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p2-t1-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('defaults to empty displayName and artist role when preferences.json does not exist', async () => {
    const cacheDir = path.join(tmpRoot, 'cache-default');
    const configDir = path.join(tmpRoot, 'config-default');
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      expect(svc.getUserProfile()).toEqual({ displayName: '', role: 'artist' });
    } finally {
      await svc.close();
    }
  });

  it('migrates legacy preferences.json without userProfile additively and idempotently without data loss', async () => {
    const cacheDir = path.join(tmpRoot, 'cache-legacy');
    const configDir = path.join(tmpRoot, 'config-legacy');
    const archiveDir = path.join(tmpRoot, 'legacy-archive');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const prefsPath = path.join(cacheDir, 'preferences.json');
    fs.writeFileSync(
      prefsPath,
      JSON.stringify(
        {
          lastArchivePath: archiveDir,
          artistProfile: {
            artistName: 'Katarzyna Kobro',
            defaultMedium: 'Oil on canvas',
            defaultCopyright: '© Katarzyna Kobro',
            defaultCity: 'Warszawa',
            defaultCountry: 'Polska',
          },
          appSettings: {
            gridColumns: 5,
            jpegLongEdge: 2600,
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      // Idempotent reads on legacy prefs
      expect(svc.getUserProfile()).toEqual({ displayName: '', role: 'artist' });
      expect(svc.getUserProfile()).toEqual({ displayName: '', role: 'artist' });

      // Existing settings remain intact
      expect(svc.getArtistProfile().artistName).toBe('Katarzyna Kobro');
      expect(svc.getAppSettings().gridColumns).toBe(5);
      expect(svc.getAppSettings().jpegLongEdge).toBe(2600);

      // Saving userProfile preserves all existing preference keys and writes outside archive
      const saved = svc.saveUserProfile({ displayName: '  Katarzyna Kobro  ', role: 'gallerist' });
      expect(saved).toEqual({ displayName: 'Katarzyna Kobro', role: 'gallerist' });
      expect(svc.getUserProfile()).toEqual({ displayName: 'Katarzyna Kobro', role: 'gallerist' });
      expect(svc.getArtistProfile().artistName).toBe('Katarzyna Kobro');
      expect(svc.getAppSettings().gridColumns).toBe(5);
      expect(fs.existsSync(path.join(archiveDir, 'preferences.json'))).toBe(false);
    } finally {
      await svc.close();
    }
  });
});
