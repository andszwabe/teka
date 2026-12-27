import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkLatestRelease,
  pickReleaseForPlatform,
  type ReleaseFetch,
} from '../../src/core/updates/release-check';
import { resolveUpdateMode } from '../../src/electron/update-service';
import {
  compareVersions,
  isNewerVersion,
  isUpdatePhaseBusy,
  LATEST_RELEASE_API_URL,
  RELEASES_URL,
  updateReducer,
  type UpdateState,
} from '../../src/shared/updates';

const asset = (name: string) => ({
  name,
  browser_download_url: `${RELEASES_URL}/download/v0.2.0/${name}`,
});

const release = (patch: Record<string, unknown> = {}) => ({
  tag_name: 'v0.2.0',
  draft: false,
  prerelease: false,
  html_url: `${RELEASES_URL}/tag/v0.2.0`,
  assets: [asset('TEKA-x86_64.AppImage'), asset('TEKA-0.2.0-arm64.dmg')],
  ...patch,
});

const answering = (json: unknown, status = 200): ReleaseFetch =>
  vi.fn(async () => ({ ok: status < 300, status, json: async () => json }));

const check = (fetch: ReleaseFetch, currentVersion = '0.1.22', arch = 'arm64') =>
  checkLatestRelease({ fetch, currentVersion, arch, platform: 'darwin' });

describe('versions', () => {
  it('compares x.y.z numerically', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.9.9', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(isNewerVersion('0.2.0', '0.1.22')).toBe(true);
    expect(isNewerVersion('0.1.22', '0.1.22')).toBe(false);
    expect(isNewerVersion('0.1.21', '0.1.22')).toBe(false);
  });

  it.each(['1.2', '1.2.3.4', 'v1.2.3', '1.2.3-rc.1', '01.2.3', ' 1.2.3', ''])(
    'refuses %j',
    (value) => {
      expect(() => compareVersions(value, '1.0.0')).toThrow();
      expect(isNewerVersion(value, '0.0.1')).toBe(false);
    },
  );
});

describe('update reducer', () => {
  const idle: UpdateState = { currentVersion: '0.1.22', mode: 'in-place', phase: 'idle' };
  const at = '2026-01-01T00:00:00.000Z';

  it('walks from check to install', () => {
    let state = updateReducer(idle, { type: 'start-check' });
    expect(state.phase).toBe('checking');
    state = updateReducer(state, { type: 'available', version: '0.2.0', checkedAt: at });
    expect(state).toMatchObject({ phase: 'available', version: '0.2.0', checkedAt: at });
    state = updateReducer(state, { type: 'download-start' });
    state = updateReducer(state, { type: 'download-progress', percent: 140 });
    expect(state).toMatchObject({ phase: 'downloading', percent: 100 });
    state = updateReducer(state, { type: 'download-done' });
    expect(state).toEqual({ ...idle, phase: 'ready', version: '0.2.0', checkedAt: at });
    state = updateReducer(state, { type: 'install-start' });
    expect(state.phase).toBe('installing');
  });

  it('keeps the update ready after a refused install and clears errors on the next check', () => {
    const ready: UpdateState = { ...idle, phase: 'ready', version: '0.2.0' };
    const refused = updateReducer(ready, { type: 'install-refused', message: 'busy' });
    expect(refused).toMatchObject({ phase: 'ready', version: '0.2.0', error: 'busy' });
    const failed = updateReducer(ready, { type: 'error', message: 'no' });
    expect(failed).toMatchObject({ phase: 'error', error: 'no' });
    expect(updateReducer(failed, { type: 'start-check' })).toEqual({ ...idle, phase: 'checking' });
    expect(updateReducer(failed, { type: 'up-to-date', checkedAt: at })).toEqual({
      ...idle,
      phase: 'up-to-date',
      checkedAt: at,
    });
  });

  it('returns to available, without an error, when a download is abandoned', () => {
    const available = updateReducer(idle, { type: 'available', version: '0.2.0', checkedAt: at });
    const downloading = updateReducer(available, { type: 'download-start' });
    expect(updateReducer(downloading, { type: 'download-abandoned' })).toEqual(available);

    const ready = updateReducer(downloading, { type: 'download-done' });
    for (const state of [idle, available, ready]) {
      expect(updateReducer(state, { type: 'download-abandoned' })).toBe(state);
    }
  });

  it('turns installation on quit on and off only while an update is ready', () => {
    const ready: UpdateState = { ...idle, phase: 'ready', version: '0.2.0', checkedAt: at };
    const armed = updateReducer(ready, { type: 'install-on-quit', enabled: true });
    expect(armed).toEqual({ ...ready, installsOnQuit: true });
    const disarmed = updateReducer(armed, { type: 'install-on-quit', enabled: false });
    expect(disarmed).toEqual(ready);
    expect('installsOnQuit' in disarmed).toBe(false);

    for (const phase of ['idle', 'available', 'downloading', 'installing', 'error'] as const) {
      const state: UpdateState = { ...idle, phase };
      expect(updateReducer(state, { type: 'install-on-quit', enabled: true })).toBe(state);
    }
  });

  it('ignores progress outside a download and names the busy phases', () => {
    expect(updateReducer(idle, { type: 'download-progress', percent: 5 })).toBe(idle);
    expect(['checking', 'downloading', 'installing'].every((p) => isUpdatePhaseBusy(p as never))).toBe(
      true,
    );
    expect(isUpdatePhaseBusy('ready')).toBe(false);
  });
});

describe('update mode', () => {
  it.each([
    ['linux', false, '/tmp/TEKA.AppImage', '/tmp/.mount_TEKA', '/tmp/.mount_TEKA/teka', 'unsupported'],
    ['linux', true, '/tmp/TEKA.AppImage', '/tmp/.mount_TEKA', '/tmp/.mount_TEKA/teka', 'in-place'],
    ['linux', true, undefined, undefined, undefined, 'unsupported'],
    [
      'linux',
      true,
      '/tmp/IDE.AppImage',
      '/tmp/.mount_IDE',
      '/usr/bin/teka',
      'unsupported',
    ],
    ['darwin', true, undefined, undefined, undefined, 'download-page'],
    ['darwin', false, undefined, undefined, undefined, 'unsupported'],
    ['win32', true, undefined, undefined, undefined, 'unsupported'],
  ] as const)(
    '%s packaged=%s appImage=%s appDir=%s execPath=%s is %s',
    (platform, isPackaged, appImage, appDir, execPath, mode) => {
      expect(resolveUpdateMode({ platform, isPackaged, appImage, appDir, execPath })).toBe(mode);
    },
  );
});

describe('macOS update mode', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-mode-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function bundle(parent = root, marker = true): string {
    const contents = path.join(parent, 'TEKA.app', 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    if (marker) fs.writeFileSync(path.join(contents, 'Resources', 'mac-updates-enabled'), '');
    return path.join(contents, 'MacOS', 'TEKA');
  }

  const mode = (execPath: string | undefined, arch = 'arm64', isPackaged = true): string =>
    resolveUpdateMode({ platform: 'darwin', arch, isPackaged, execPath });

  it('updates in place for a marked, writable arm64 bundle', () => {
    expect(mode(bundle())).toBe('in-place');
  });

  it('falls back to the download page otherwise', () => {
    const marked = bundle();
    expect(mode(marked, 'x64')).toBe('download-page');
    expect(mode(undefined)).toBe('download-page');
    expect(mode(path.join(root, 'TEKA.app', 'TEKA'))).toBe('download-page');
    expect(mode(bundle(path.join(root, 'unmarked'), false))).toBe('download-page');
    expect(mode(bundle(path.join(root, 'AppTranslocation', 'id')))).toBe('download-page');
    expect(mode('/Volumes/TEKA/TEKA.app/Contents/MacOS/TEKA')).toBe('download-page');
    expect(mode(marked, 'arm64', false)).toBe('unsupported');
  });

  // chmod does not stop root, so writability is exercised only for ordinary users.
  it.skipIf(process.getuid?.() === 0).each([
    ['bundle', 'TEKA.app'],
    ['parent folder', '.'],
  ])('needs a writable %s', (_label, locked) => {
    const execPath = bundle();
    fs.chmodSync(path.join(root, locked), 0o555);
    try {
      expect(mode(execPath)).toBe('download-page');
    } finally {
      fs.chmodSync(path.join(root, locked), 0o755);
    }
  });
});

describe('installsOnQuit', () => {
  it('survives every action', () => {
    let state: UpdateState = {
      currentVersion: '0.1.0',
      mode: 'in-place',
      phase: 'idle',
      installsOnQuit: true,
    };
    const actions: Parameters<typeof updateReducer>[1][] = [
      { type: 'start-check' },
      { type: 'check-abandoned' },
      { type: 'up-to-date', checkedAt: 'now' },
      { type: 'available', version: '0.2.0', checkedAt: 'now' },
      { type: 'download-start' },
      { type: 'download-progress', percent: 1 },
      { type: 'download-done' },
      { type: 'install-start' },
      { type: 'install-refused', message: 'no' },
      { type: 'error', message: 'no' },
    ];
    for (const action of actions) {
      state = updateReducer(state, action);
      expect(state.installsOnQuit, action.type).toBe(true);
    }
  });
});

describe('release check', () => {
  it('asks the latest-release endpoint and picks the disk image for the architecture', async () => {
    const fetch = answering(release());
    await expect(check(fetch)).resolves.toEqual({
      version: '0.2.0',
      downloadUrl: `${RELEASES_URL}/download/v0.2.0/TEKA-0.2.0-arm64.dmg`,
      htmlUrl: `${RELEASES_URL}/tag/v0.2.0`,
    });
    expect(fetch).toHaveBeenCalledWith(LATEST_RELEASE_API_URL, expect.anything());
  });

  it('offers an x64 Mac only an x64 disk image', () => {
    expect(pickReleaseForPlatform(release(), 'x64', 'darwin')).toBeNull();
    const both = release({ assets: [asset('TEKA-0.2.0-arm64.dmg'), asset('TEKA-0.2.0.dmg')] });
    expect(pickReleaseForPlatform(both, 'x64', 'darwin')?.downloadUrl).toMatch(/TEKA-0\.2\.0\.dmg$/);
  });

  it.each([
    ['a draft', { draft: true }],
    ['a prerelease', { prerelease: true }],
    ['a tag without v', { tag_name: '0.2.0' }],
    ['a prerelease tag', { tag_name: 'v0.2.0-rc.1' }],
    ['no assets', { assets: undefined }],
    ['no disk image', { assets: [asset('TEKA-x86_64.AppImage')] }],
  ])('rejects %s', (_label, patch) => {
    expect(pickReleaseForPlatform(release(patch), 'arm64', 'darwin')).toBeNull();
  });

  it('reports nothing for the same or an older release', async () => {
    await expect(check(answering(release()), '0.2.0')).resolves.toBeNull();
    await expect(check(answering(release()), '0.3.0')).resolves.toBeNull();
  });

  it('throws on network, HTTP and JSON failures', async () => {
    await expect(
      check(async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    await expect(check(answering({}, 404))).rejects.toThrow('404');
    await expect(check(answering('<html>'))).rejects.toThrow('unexpected');
    await expect(
      check(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad JSON');
        },
      })),
    ).rejects.toThrow('bad JSON');
  });
});
