import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolvePreferencesPath } from '../../src/core/db/paths';
import { writePreferencesPatch } from '../../src/core/db/preferences';
import { createDefaultPlatformAdapter,type PlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const DAMAGED = '{\n  "vaults": [{ "id": "v1", "path": "/archive", "label": "Archi';

describe('P-42: a damaged preferences.json is never replaced', () => {
  let tmpRoot: string;
  let vault: string;
  let configDir: string;
  let prefsPath: string;
  let platform: PlatformAdapter;

  beforeEach(() => {
    tmpRoot = createTempDir('teka-corrupt-prefs-');
    vault = path.join(tmpRoot, 'vault');
    configDir = path.join(tmpRoot, 'config');
    prefsPath = resolvePreferencesPath(configDir);
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
      configBaseDirOverride: configDir,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempDir(tmpRoot);
  });

  function expectKeptAside(): void {
    expect(fs.readFileSync(prefsPath, 'utf8')).toBe(DAMAGED);
    const copies = fs
      .readdirSync(configDir)
      .filter((name) => name.startsWith('preferences.json.corrupt-'));
    expect(copies).toHaveLength(1);
    expect(fs.readFileSync(path.join(configDir, copies[0]), 'utf8')).toBe(DAMAGED);
  }

  it('the preferences writer refuses to save, every time', () => {
    fs.writeFileSync(prefsPath, DAMAGED);
    const save = () => writePreferencesPatch(prefsPath, { lastArchivePath: vault });
    expect(save).toThrow(/damaged and was not overwritten/);
    expect(save).toThrow(/damaged and was not overwritten/);
    expectKeptAside();
  });

  it('the archive-service writer refuses to save', async () => {
    fs.writeFileSync(prefsPath, DAMAGED);
    const service = new ArchiveService(platform);
    try {
      await expect(service.openArchive(vault)).rejects.toThrow(/damaged and was not overwritten/);
      expectKeptAside();
    } finally {
      await service.close();
    }
  });

  it('an interrupted write leaves the previous file whole', () => {
    const before = '{"vaults":[{"id":"v1","path":"/archive"}]}';
    fs.writeFileSync(prefsPath, before);
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('injected crash');
    });
    const save = () => writePreferencesPatch(prefsPath, { lastArchivePath: vault });
    expect(save).toThrow(/injected crash/);
    expect(fs.readFileSync(prefsPath, 'utf8')).toBe(before);

    save();
    expect(JSON.parse(fs.readFileSync(prefsPath, 'utf8'))).toEqual({
      vaults: [{ id: 'v1', path: '/archive' }],
      lastArchivePath: vault,
    });
  });
});
