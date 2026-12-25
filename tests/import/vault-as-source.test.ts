import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probeSource } from '../../src/core/import-session/probe';
import { ImportRefusalError } from '../../src/core/import-session/types';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { makeJpegBuffer } from '../fixtures/helpers';

/**
 * S5B-02: a TEKA vault is never a delivery. The refusal is decided by one root marker read (or the
 * zip's entry list), before any extraction, walk or session folder exists.
 */
describe('vault as import source', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  async function writeImage(dir: string, name = 'shot-01.jpg'): Promise<void> {
    fs.writeFileSync(
      path.join(dir, name),
      await makeJpegBuffer(320, 240, { r: 120, g: 90, b: 70 }),
    );
  }

  async function refusalOf(run: Promise<unknown>): Promise<ImportRefusalError> {
    const caught = await run.then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ImportRefusalError);
    return caught as ImportRefusalError;
  }

  it('refuses a folder whose .teka/vault.json carries an id, and creates no session folder', async () => {
    const source = makeTempDir('teka-vault-source-');
    await writeImage(source);
    fs.mkdirSync(path.join(source, '.teka'));
    fs.writeFileSync(
      path.join(source, '.teka', 'vault.json'),
      JSON.stringify({ id: '9f1c2f6a-0c9b-4a34-9e8d-1b2a3c4d5e6f' }),
      'utf8',
    );

    const error = await refusalOf(probeSource(source, new LinuxPosixAdapter()));

    expect(error.code).toBe('source_is_vault');
    expect(error.message).toBe('This folder is already a TEKA vault.');
    expect(error.vaultPath).toBe(source);
    expect(fs.existsSync(path.join(source, 'imports'))).toBe(false);
  });

  it('recognises the marker TEKA actually mints (`vaultId`)', async () => {
    const source = makeTempDir('teka-vault-source-vaultid-');
    await writeImage(source);
    fs.mkdirSync(path.join(source, '.teka'));
    fs.writeFileSync(
      path.join(source, '.teka', 'vault.json'),
      JSON.stringify({ vaultId: '9f1c2f6a-0c9b-4a34-9e8d-1b2a3c4d5e6f' }),
      'utf8',
    );

    const error = await refusalOf(probeSource(source, new LinuxPosixAdapter()));
    expect(error.code).toBe('source_is_vault');
  });

  it('does not refuse a folder with an empty .teka/ directory but no vault.json', async () => {
    const source = makeTempDir('teka-vault-empty-teka-');
    await writeImage(source);
    fs.mkdirSync(path.join(source, '.teka'));

    const probe = await probeSource(source, new LinuxPosixAdapter());

    expect(probe.kind).toBe('folder');
    expect(probe.imageCount).toBe(1);
  });

  it('does not refuse an ordinary delivery folder', async () => {
    const source = makeTempDir('teka-vault-ordinary-');
    await writeImage(source);

    const probe = await probeSource(source, new LinuxPosixAdapter());

    expect(probe.kind).toBe('folder');
    expect(probe.imageCount).toBe(1);
  });

  it('refuses the open vault itself and any folder inside it', async () => {
    const openVault = makeTempDir('teka-vault-open-');
    fs.mkdirSync(path.join(openVault, '.teka'));
    fs.writeFileSync(
      path.join(openVault, '.teka', 'vault.json'),
      JSON.stringify({ vaultId: '9f1c2f6a-0c9b-4a34-9e8d-1b2a3c4d5e6f' }),
      'utf8',
    );
    const nested = path.join(openVault, '2026', 'exhibition');
    fs.mkdirSync(nested, { recursive: true });
    await writeImage(nested);

    const own = await refusalOf(
      probeSource(openVault, {
        platform: new LinuxPosixAdapter(),
        currentVaultPath: openVault,
      }),
    );
    expect(own.code).toBe('source_is_vault');
    expect(own.vaultPath).toBe(openVault);

    const inside = await refusalOf(
      probeSource(nested, {
        platform: new LinuxPosixAdapter(),
        currentVaultPath: openVault,
      }),
    );
    expect(inside.code).toBe('source_is_vault');
    expect(inside.vaultPath).toBe(openVault);
  });

  it('does not treat a look-alike sibling folder as inside the open vault', async () => {
    const parent = makeTempDir('teka-vault-sibling-');
    const openVault = path.join(parent, 'vault');
    const sibling = path.join(parent, 'vault-2');
    fs.mkdirSync(openVault, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    await writeImage(sibling);

    const probe = await probeSource(sibling, {
      platform: new LinuxPosixAdapter(),
      currentVaultPath: openVault,
    });

    expect(probe.imageCount).toBe(1);
  });

  it('refuses a .zip whose root entries contain .teka/vault.json, before extraction', async () => {
    const work = makeTempDir('teka-vault-zip-');
    const vault = path.join(work, 'vault');
    fs.mkdirSync(path.join(vault, '.teka'), { recursive: true });
    fs.writeFileSync(
      path.join(vault, '.teka', 'vault.json'),
      JSON.stringify({ id: '9f1c2f6a-0c9b-4a34-9e8d-1b2a3c4d5e6f' }),
      'utf8',
    );
    await writeImage(vault);
    const zipPath = path.join(work, 'vault.zip');
    execFileSync('zip', ['-qr', zipPath, '.teka', 'shot-01.jpg'], { cwd: vault });

    const cacheDir = makeTempDir('teka-vault-zip-cache-');
    const error = await refusalOf(
      probeSource(zipPath, new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir })),
    );

    expect(error.code).toBe('source_is_vault');
    expect(error.message).toBe('This folder is already a TEKA vault.');
    // Nothing was extracted: the cache's ingest tree was never created.
    expect(fs.existsSync(path.join(cacheDir, 'ingest'))).toBe(false);
  }, 120000);

  it('also refuses a .zip that wraps the vault in one top-level folder', async () => {
    const work = makeTempDir('teka-vault-zip-wrapped-');
    const vault = path.join(work, 'my-vault');
    fs.mkdirSync(path.join(vault, '.teka'), { recursive: true });
    fs.writeFileSync(
      path.join(vault, '.teka', 'vault.json'),
      JSON.stringify({ vaultId: '9f1c2f6a-0c9b-4a34-9e8d-1b2a3c4d5e6f' }),
      'utf8',
    );
    await writeImage(vault);
    const zipPath = path.join(work, 'wrapped.zip');
    execFileSync('zip', ['-qr', zipPath, 'my-vault'], { cwd: work });

    const cacheDir = makeTempDir('teka-vault-zip-wrapped-cache-');
    const error = await refusalOf(
      probeSource(zipPath, new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir })),
    );

    expect(error.code).toBe('source_is_vault');
    expect(fs.existsSync(path.join(cacheDir, 'ingest'))).toBe(false);
  }, 120000);
});
