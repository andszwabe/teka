import fs from 'node:fs';
import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSession, listResumable, setSource } from '../../src/core/import-session/service';
import { readOrCreateVaultId, readVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import type { ImportContext } from '../../src/shared/import-context';
import type { ArchiveSummary, VaultState } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

type ResolveActiveVaultRawPath = (
  summary: Pick<ArchiveSummary, 'archiveRootNfc'> | null,
  vaultState: VaultState,
) => string | null;

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeContext(): ImportContext {
  return {
    captureType: 'studio',
    photographer: 'Marcel Broodthaers',
    eventName: '',
    credit: '',
    year: '2026',
    venue: '',
    city: '',
    country: '',
    curator: '',
    untitledWord: 'untitled',
    withArtists: [],
  };
}

describe('S-9: raw filesystem paths are used for all disk access on NFD vaults', () => {
  const tmpDirs: string[] = [];
  let server: ViteDevServer | undefined;
  let resolveActiveVaultRawPath: ResolveActiveVaultRawPath;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as {
      resolveActiveVaultRawPath: ResolveActiveVaultRawPath;
    };
    resolveActiveVaultRawPath = appMod.resolveActiveVaultRawPath;
  });

  afterAll(async () => {
    await server?.close();
  });

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) cleanupTempDir(dir);
  });

  it('writes vault.json inside an NFD vault without creating a second NFC directory', () => {
    const tmpRoot = createTempDir('teka-s9-nfd-');
    tmpDirs.push(tmpRoot);

    const nfdName = 'cafe\u0301-vault';
    const nfcName = nfdName.normalize('NFC');
    expect(nfdName).not.toBe(nfcName);

    const nfdVault = path.join(tmpRoot, nfdName);
    fs.mkdirSync(nfdVault, { recursive: true });
    // Listed names, not existsSync: APFS resolves the NFC spelling to the NFD entry.
    expect(fs.readdirSync(tmpRoot)).toEqual([nfdName]);

    expect(vaultStatePath(nfdVault)).toBe(path.join(nfdVault, '.teka', 'vault.json'));

    const vaultId = readOrCreateVaultId(nfdVault);
    expect(fs.existsSync(path.join(nfdVault, '.teka', 'vault.json'))).toBe(true);
    expect(readVaultId(nfdVault)).toBe(vaultId);
    expect(fs.readdirSync(tmpRoot)).toEqual([nfdName]);
  });

  it('creates and lists import sessions inside an NFD vault and preserves raw NFD source paths', () => {
    const tmpRoot = createTempDir('teka-s9-session-');
    tmpDirs.push(tmpRoot);

    const nfdName = 'cafe\u0301-vault';
    const nfdVault = path.join(tmpRoot, nfdName);
    fs.mkdirSync(nfdVault, { recursive: true });

    const created = createSession({
      vault: nfdVault,
      branch: 'studio',
      context: makeContext(),
      dateIso: '2026-05-04T10:00:00.000Z',
    });

    const importsRoot = path.join(nfdVault, 'imports');
    expect(fs.existsSync(path.join(importsRoot, created.folderName, 'session.json'))).toBe(true);
    expect(fs.readdirSync(tmpRoot)).toEqual([nfdName]);
    expect(listResumable(importsRoot).map((s) => s.id)).toEqual([created.id]);

    const nfdSource = path.join(tmpRoot, 'de\u0301livery');
    const nfcSource = nfdSource.normalize('NFC');
    const withSource = setSource(importsRoot, created.id, nfdSource, 'folder');
    expect(withSource.sourcePath).toBe(nfdSource);
    expect(withSource.sourcePath).not.toBe(nfcSource);

    // Same path spelled in NFC compares equal and does not reset the recorded sourcePath/stage.
    const sameSource = setSource(importsRoot, created.id, nfcSource, 'folder');
    expect(sameSource.sourcePath).toBe(nfcSource);
    expect(sameSource.stage).toBe(withSource.stage);
  });

  it('resolveActiveVaultRawPath prefers the raw vault path matching archiveRootNfc', () => {
    const nfdVault = '/tmp/cafe\u0301-vault';
    const nfcVault = nfdVault.normalize('NFC');
    expect(nfdVault).not.toBe(nfcVault);

    const resolved = resolveActiveVaultRawPath(
      { archiveRootNfc: nfcVault },
      {
        activeVaultId: 'v1',
        vaults: [{ id: 'v1', path: nfdVault, label: 'Cafe Vault', artistName: null }],
      },
    );
    expect(resolved).toBe(nfdVault);
    expect(resolved).not.toBe(nfcVault);

    expect(
      resolveActiveVaultRawPath(
        { archiveRootNfc: nfcVault },
        { activeVaultId: null, vaults: [] },
      ),
    ).toBe(nfcVault);

    expect(
      resolveActiveVaultRawPath(null, { activeVaultId: null, vaults: [] }),
    ).toBeNull();
  });
});
