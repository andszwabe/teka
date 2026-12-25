import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { readOrCreateVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const TRUNCATED = '{\n  "schemaVersion": 1,\n  "vaultId": "0b0e4c1e-6f';

describe('P-18: an unreadable vault.json never becomes a new vault identity', () => {
  let tmpRoot: string;
  let vault: string;
  let statePath: string;

  beforeEach(() => {
    tmpRoot = createTempDir('teka-vault-json-');
    vault = path.join(tmpRoot, 'vault');
    statePath = vaultStatePath(vault);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
  });

  afterEach(() => cleanupTempDir(tmpRoot));

  const quarantined = (): string[] =>
    fs.readdirSync(path.dirname(statePath)).filter((name) => name.startsWith('vault.json.corrupt-'));

  it('keeps a copy of a truncated file, leaves the original and throws on every attempt', () => {
    fs.writeFileSync(statePath, TRUNCATED);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(() => readOrCreateVaultId(vault)).toThrow(/damaged and was not overwritten/);
      expect(fs.readFileSync(statePath, 'utf8')).toBe(TRUNCATED);
      expect(quarantined()).toHaveLength(1);
    }
    expect(fs.readFileSync(path.join(path.dirname(statePath), quarantined()[0]), 'utf8')).toBe(
      TRUNCATED,
    );
  });

  it.each(['', 'null', '[]'])('refuses %j, which is not a vault state object', (content) => {
    fs.writeFileSync(statePath, content);
    expect(() => readOrCreateVaultId(vault)).toThrow(/damaged/);
    expect(fs.readFileSync(statePath, 'utf8')).toBe(content);
  });

  it('refuses a read error other than a missing file', () => {
    fs.mkdirSync(statePath);
    expect(() => readOrCreateVaultId(vault)).toThrow(/Cannot read/);
    expect(fs.statSync(statePath).isDirectory()).toBe(true);
  });

  it('refuses to replace an id it does not recognise', () => {
    fs.writeFileSync(statePath, '{"vaultId":"not-a-uuid"}');
    expect(() => readOrCreateVaultId(vault)).toThrow(/invalid vaultId/);
    expect(fs.readFileSync(statePath, 'utf8')).toBe('{"vaultId":"not-a-uuid"}');
  });

  it('still mints an id for a missing file and for valid JSON without one', () => {
    const minted = readOrCreateVaultId(vault);
    expect(readOrCreateVaultId(vault)).toBe(minted);

    fs.writeFileSync(statePath, '{"defaults":{"city":"Brussels"}}');
    const added = readOrCreateVaultId(vault);
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8'))).toEqual({
      defaults: { city: 'Brussels' },
      vaultId: added,
    });
  });

  it('fails the open of the vault', async () => {
    fs.writeFileSync(statePath, TRUNCATED);
    const service = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
        configBaseDirOverride: path.join(tmpRoot, 'config'),
      }),
    );
    try {
      await expect(service.openArchive(vault)).rejects.toThrow(/damaged and was not overwritten/);
      expect(service.getOpenVaultRoot()).toBeNull();
      expect(fs.readFileSync(statePath, 'utf8')).toBe(TRUNCATED);
    } finally {
      await service.close();
    }
  });
});
