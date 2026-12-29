import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { loadTheme, saveTheme, type ThemeBridge } from '../../src/shared/theme';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('the theme is remembered', () => {
  let tmpRoot: string;
  let configDir: string;

  beforeEach(() => {
    tmpRoot = createTempDir('teka-theme-');
    configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(path.join(tmpRoot, 'cache'), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
  });

  afterEach(() => cleanupTempDir(tmpRoot));

  /** One launch of TEKA on the same settings folder. */
  async function launch<T>(run: (bridge: ThemeBridge) => Promise<T>): Promise<T> {
    const service = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
        configBaseDirOverride: configDir,
      }),
      { close: async () => {} } as unknown as ExifToolEngine,
    );
    try {
      return await run({
        getAppSettings: async () => service.getAppSettings(),
        saveAppSettings: async (settings) => service.saveAppSettings(settings),
      });
    } finally {
      await service.close();
    }
  }

  it('starts light, and starts dark after dark was chosen', async () => {
    expect(await launch(loadTheme)).toBe('light');
    await launch(async (bridge) => {
      await bridge.saveAppSettings({ ...(await bridge.getAppSettings()), gridColumns: 6 });
      await saveTheme('dark', bridge);
    });
    expect(await launch(loadTheme)).toBe('dark');
    expect((await launch((bridge) => bridge.getAppSettings())).gridColumns).toBe(6);
  });

  it('starts light when the saved value makes no sense', async () => {
    fs.writeFileSync(
      path.join(configDir, 'preferences.json'),
      JSON.stringify({ appSettings: { theme: 'purple' } }),
      'utf8',
    );
    expect(await launch(loadTheme)).toBe('light');
  });
});
