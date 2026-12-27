import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { AppSettings } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('update settings', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-update-settings-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  const open = (name: string): ArchiveService =>
    new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, name, 'cache'),
        configBaseDirOverride: path.join(tmpRoot, name, 'config'),
      }),
      engine,
    );

  it('defaults to on, also when saved settings lack it, and round-trips off', async () => {
    const first = open('a');
    const settings = first.getAppSettings();
    expect(settings.checkForUpdatesOnStartup).toBe(true);

    const legacy: Partial<AppSettings> = { ...settings };
    delete legacy.checkForUpdatesOnStartup;
    expect(first.saveAppSettings(legacy as AppSettings).checkForUpdatesOnStartup).toBe(true);

    first.saveAppSettings({ ...settings, checkForUpdatesOnStartup: false });
    await first.close();

    const second = open('a');
    expect(second.getAppSettings().checkForUpdatesOnStartup).toBe(false);
    await second.close();
  });

  it('keeps automatic installation off unless it is saved as true', async () => {
    const first = open('b');
    const settings = first.getAppSettings();
    expect(settings.installUpdatesAutomatically).toBe(false);

    const legacy: Partial<AppSettings> = { ...settings };
    delete legacy.installUpdatesAutomatically;
    expect(first.saveAppSettings(legacy as AppSettings).installUpdatesAutomatically).toBe(false);

    first.saveAppSettings({ ...settings, installUpdatesAutomatically: true });
    await first.close();

    const second = open('b');
    expect(second.getAppSettings().installUpdatesAutomatically).toBe(true);
    second.saveAppSettings({ ...settings, installUpdatesAutomatically: false });
    await second.close();

    const third = open('b');
    expect(third.getAppSettings().installUpdatesAutomatically).toBe(false);
    await third.close();
  });
});
