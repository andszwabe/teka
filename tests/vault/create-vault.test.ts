import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const exposed = new Map<string, unknown>();
  return { handlers, exposed };
});

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      electronMock.handlers.set(channel, fn);
    },
  },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) =>
      electronMock.handlers.get(channel)!({}, ...args),
    on: () => {},
    removeListener: () => {},
  },
  contextBridge: {
    exposeInMainWorld: (key: string, api: unknown) => {
      electronMock.exposed.set(key, api);
    },
  },
  dialog: {},
  shell: {},
}));

import { ArchiveService } from '../../src/core/archive-service';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { buildVaultFolderName } from '../../src/core/naming/engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { vaultProfilePath } from '../../src/core/profile/vault-profile';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';
import type { CreateVaultInput, TekaApi } from '../../src/shared/ipc';
import { normalizeVaultNameParts, type VaultProfile } from '../../src/shared/profile';
import type { UserRole } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

function folderName(name: CreateVaultInput['name']): string | null {
  return buildVaultFolderName(normalizeVaultNameParts(name));
}

function readProfile(vaultRoot: string): VaultProfile {
  return JSON.parse(fs.readFileSync(vaultProfilePath(vaultRoot), 'utf8')) as VaultProfile;
}

describe('vault folder name', () => {
  it('joins the name parts, keeps capitals and folds accents', () => {
    expect(folderName({ firstName: 'Marcel', surname: 'Broodthaers' })).toBe(
      'Marcel-Broodthaers_teka',
    );
    expect(folderName({ firstName: ' Łucja ', secondName: 'Żaneta', surname: 'Ćwik-Østby' })).toBe(
      'Lucja-Zaneta-Cwik-Ostby_teka',
    );
    // Decomposed input (macOS) names the same folder as composed input.
    expect(folderName({ firstName: 'Józef'.normalize('NFD'), surname: "O'Neil" })).toBe(
      'Jozef-O-Neil_teka',
    );
  });

  it('uses the pseudonym in place of the name', () => {
    expect(folderName({ pseudonym: 'Pseudonym' })).toBe('Pseudonym_teka');
    expect(folderName({ firstName: 'Marcel', pseudonym: 'Pseudonym' })).toBe('Pseudonym_teka');
  });

  it('gives no name rather than dropping a part it cannot write', () => {
    expect(folderName({ firstName: 'Marcel', surname: '山田' })).toBeNull();
    expect(folderName({ firstName: 'Marcel', secondName: '...', surname: 'Broodthaers' })).toBeNull();
  });
});

describe('createVault', () => {
  let tmpRoot: string;
  let parent: string;
  let svc: ArchiveService;

  const input = (patch: Partial<CreateVaultInput> = {}): CreateVaultInput => ({
    parentFolder: parent,
    name: { firstName: 'Marcel', surname: 'Broodthaers' },
    role: 'artist',
    ...patch,
  });

  beforeEach(() => {
    tmpRoot = createTempDir('teka-create-vault-');
    parent = path.join(tmpRoot, 'parent');
    fs.mkdirSync(parent);
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
      configBaseDirOverride: path.join(tmpRoot, 'config'),
    });
    svc = new ArchiveService(platform, { close: async () => {} } as unknown as ExifToolEngine);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await svc.close();
    cleanupTempDir(tmpRoot);
  });

  it('creates, opens and registers the vault with its name parts and role', async () => {
    const created = await svc.createVault(
      input({ mainLanguage: 'pl', secondLanguage: 'en', defaultCity: 'Brussels' }),
    );
    const vault = path.join(parent, 'Marcel-Broodthaers_teka');

    expect(fs.readdirSync(parent)).toEqual(['Marcel-Broodthaers_teka']);
    expect(created.vault).toMatchObject({ path: vault, artistName: 'Marcel Broodthaers' });
    expect(created.state.activeVaultId).toBe(created.vault.id);
    expect(created.identityStatus).toMatchObject({
      hasVaultProfile: true,
      needsFirstRunIdentity: false,
    });
    expect(svc.getOpenVaultRoot()).toBe(vault.normalize('NFC'));
    const nameParts = {
      firstName: 'Marcel',
      secondName: '',
      surname: 'Broodthaers',
      pseudonym: '',
    };
    expect(readProfile(vault)).toMatchObject({
      role: 'artist',
      mainLanguage: 'pl',
      secondLanguage: 'en',
      nameParts,
      artistProfile: { artistName: 'Marcel Broodthaers', defaultCity: 'Brussels' },
    });

    // A later profile save keeps the name parts.
    svc.saveUserProfile({ displayName: 'Studio', role: 'gallerist' });
    expect(readProfile(vault)).toMatchObject({ displayName: 'Studio', nameParts });
  });

  it('names the vault after a pseudonym, with no first name or surname needed', async () => {
    const created = await svc.createVault(input({ name: { pseudonym: 'Pseudonym' } }));
    expect(created.vault.path).toBe(path.join(parent, 'Pseudonym_teka'));
    expect(readProfile(created.vault.path).artistProfile.artistName).toBe('Pseudonym');
  });

  it.each<[string, Partial<CreateVaultInput>]>([
    ['FIRST_NAME_REQUIRED', { name: { firstName: '  ', surname: 'Broodthaers' } }],
    ['SURNAME_REQUIRED', { name: { firstName: 'Marcel', surname: ' ' } }],
    ['NAME_NOT_USABLE', { name: { firstName: 'Marcel', surname: '山田' } }],
    ['NAME_NOT_USABLE', { name: { firstName: 'Marcel', surname: 'B'.repeat(100) } }],
    ['ROLE_REQUIRED', { role: 'curator' as unknown as UserRole }],
    ['LANGUAGE_INVALID', { mainLanguage: 'not a language' }],
    ['PARENT_NOT_FOUND', { parentFolder: '' }],
  ])('refuses with %s and writes nothing: %j', async (code, patch) => {
    await expect(svc.createVault(input(patch))).rejects.toMatchObject({ code });
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(svc.getVaultState().vaults).toEqual([]);
  });

  it('refuses a missing parent folder without creating it', async () => {
    const missing = path.join(tmpRoot, 'missing');
    await expect(svc.createVault(input({ parentFolder: missing }))).rejects.toMatchObject({
      code: 'PARENT_NOT_FOUND',
    });
    expect(fs.existsSync(missing)).toBe(false);
  });

  it.each(['Marcel-Broodthaers_teka', 'marcel-broodthaers_TEKA'])(
    'refuses when %s exists and leaves it untouched',
    async (existing) => {
      const existingPath = path.join(parent, existing);
      fs.mkdirSync(existingPath);
      fs.writeFileSync(path.join(existingPath, 'notes.txt'), 'mine', 'utf8');

      await expect(svc.createVault(input())).rejects.toMatchObject({
        code: 'VAULT_FOLDER_EXISTS',
        existingPath,
      });
      expect(fs.readdirSync(parent)).toEqual([existing]);
      expect(fs.readdirSync(existingPath)).toEqual(['notes.txt']);
      expect(fs.readFileSync(path.join(existingPath, 'notes.txt'), 'utf8')).toBe('mine');
    },
  );

  it('a failure while opening leaves no folder and no registered vault', async () => {
    vi.spyOn(svc, 'rescanArchive').mockRejectedValueOnce(new Error('forced scan failure'));
    await expect(svc.createVault(input())).rejects.toMatchObject({
      code: 'CREATE_FAILED',
      message: expect.stringContaining('forced scan failure') as string,
    });
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(svc.getOpenVaultRoot()).toBeNull();
    expect(svc.getVaultState()).toEqual({ vaults: [], activeVaultId: null });
    expect(svc.getLastArchivePath()).toBeNull();
  });

  it('a failure while writing the profile removes the folder and restores the previous vault', async () => {
    const previous = path.join(tmpRoot, 'previous');
    fs.mkdirSync(previous);
    await svc.addVault({ path: previous, label: 'Previous' });
    const stateBefore = svc.getVaultState();

    // The vault is open and registered by now; the profile rename is the step that fails.
    const realRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith(path.join('Marcel-Broodthaers_teka', '.teka', 'profile.json'))) {
        throw new Error('forced profile failure');
      }
      realRename(from, to);
    });
    await expect(svc.createVault(input())).rejects.toMatchObject({ code: 'CREATE_FAILED' });

    expect(fs.readdirSync(parent)).toEqual([]);
    expect(svc.getOpenVaultRoot()).toBe(previous.normalize('NFC'));
    expect(svc.getVaultState()).toEqual(stateBefore);
    expect(svc.getLastArchivePath()).toBe(previous);

    // Nothing is left over to block a second try.
    vi.restoreAllMocks();
    await expect(svc.createVault(input())).resolves.toMatchObject({
      identityStatus: { hasVaultProfile: true },
    });
  });

  it('answers over IPC with the created vault or a refusal code', async () => {
    registerIpcHandlers(svc, () => null);
    const teka = electronMock.exposed.get('teka') as TekaApi;

    const created = await teka.createVault(input());
    const vault = path.join(parent, 'Marcel-Broodthaers_teka');
    expect(created).toMatchObject({ ok: true, vault: { path: vault } });

    expect(await teka.createVault(input())).toMatchObject({
      ok: false,
      code: 'VAULT_FOLDER_EXISTS',
      existingPath: vault,
    });
    expect(await teka.createVault(undefined as unknown as CreateVaultInput)).toMatchObject({
      ok: false,
      code: 'FIRST_NAME_REQUIRED',
    });
  });
});
