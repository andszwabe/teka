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
import { isVaultFolderNamedAfter, vaultNameProblem } from '../../src/shared/vault-folder-name';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

function folderName(name: CreateVaultInput['name'], birthDate?: string): string | null {
  return buildVaultFolderName(normalizeVaultNameParts(name), birthDate);
}

function readProfile(vaultRoot: string): VaultProfile {
  return JSON.parse(fs.readFileSync(vaultProfilePath(vaultRoot), 'utf8')) as VaultProfile;
}

describe('vault folder name', () => {
  it('joins the name parts and the date of birth, keeping capitals', () => {
    expect(folderName({ firstName: 'Marcel', surname: 'Broodthaers' }, '1987-05-12')).toBe(
      'Marcel-Broodthaers_870512_teka',
    );
    expect(folderName({ firstName: ' Lukasz ', surname: 'Zak' }, '1987-05-12')).toBe(
      'Lukasz-Zak_870512_teka',
    );
    expect(folderName({ firstName: 'Marcel', secondName: 'Louis', surname: "O'Neil" })).toBe(
      'Marcel-Louis-O-Neil_teka',
    );
  });

  it('uses the pseudonym in place of the name and keeps the date', () => {
    expect(folderName({ pseudonym: 'Nike' }, '1987-05-12')).toBe('Nike_870512_teka');
    expect(folderName({ firstName: 'Marcel', pseudonym: 'Nike' })).toBe('Nike_teka');
  });

  it.each([
    ['Łukasz', 'Lukasz'],
    ['Józef'.normalize('NFD'), 'Jozef'],
    ['Zoë', 'Zoe'],
    ['Müller', 'Muller'],
    ['Strauß', 'Strauss'],
    ['Ærø', 'Aero'],
    ['Işık', 'Isik'],
    ['O’Neil', 'O-Neil'],
    ['Kaʻiulani', 'Ka-iulani'],
    ['Broodthaers Jr.', 'Broodthaers-Jr'],
    ['Anna–Maria', 'Anna-Maria'],
  ])('derives the safe form of %s', (surname, slug) => {
    const name = { firstName: 'Marcel', surname };
    expect(vaultNameProblem(normalizeVaultNameParts(name))).toBeNull();
    expect(folderName(name)).toBe(`Marcel-${slug}_teka`);
  });

  it('knows a folder as named after both spellings, and one renamed by hand as neither', () => {
    const typed = normalizeVaultNameParts({ firstName: 'Łukasz', surname: 'Kowalski' });
    const plain = normalizeVaultNameParts({ firstName: 'Lukasz', surname: 'Kowalski' });
    for (const name of [typed, plain]) {
      expect(isVaultFolderNamedAfter('/v/Lukasz-Kowalski_920101_teka', name, '1992-01-01')).toBe(true);
      expect(isVaultFolderNamedAfter('/v/Łukasz-Kowalski_920101_teka', name, '1992-01-01')).toBe(false);
      expect(isVaultFolderNamedAfter('/v/my archive', name, '1992-01-01')).toBe(false);
    }
  });

  it.each([...'/\\:*?"<>|'])('refuses %s and says why', (char) => {
    const surname = `a${char}b`;
    expect(folderName({ firstName: 'Marcel', surname })).toBeNull();
    expect(vaultNameProblem(normalizeVaultNameParts({ firstName: 'Marcel', surname }))).toEqual({
      code: 'NAME_NOT_USABLE',
      message: `The character ${char} cannot be used, because a folder name cannot contain it.`,
    });
  });

  it.each([
    ['山田', '山'],
    ['Марія', 'М'],
    ['Νίκος', 'Ν'],
  ])('refuses %s, naming the letter it has no Latin spelling for', (surname, letter) => {
    expect(folderName({ firstName: 'Marcel', surname })).toBeNull();
    const problem = vaultNameProblem(normalizeVaultNameParts({ firstName: 'Marcel', surname }))!;
    expect(problem.code).toBe('NAME_NOT_USABLE');
    expect(problem.message).toContain(`has no Latin spelling for ${letter}.`);
  });

  it('gives no name rather than dropping a part without a letter', () => {
    const name = { firstName: 'Marcel', secondName: '-', surname: 'Broodthaers' };
    expect(folderName(name)).toBeNull();
    expect(vaultNameProblem(normalizeVaultNameParts(name))?.message).toContain('letter or number');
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
    ['NAME_NOT_USABLE', { name: { firstName: 'Marcel<', surname: 'Zak' } }],
    ['NAME_NOT_USABLE', { name: { firstName: 'Marcel', surname: 'B'.repeat(100) } }],
    ['ROLE_REQUIRED', { role: 'admin' as unknown as UserRole }],
    ['BIRTH_DATE_INVALID', { birthDate: '1924-02-31' }],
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

  it('stores the date of birth and keeps it through a later save', async () => {
    const { vault } = await svc.createVault(input({ role: 'curator', birthDate: '1924-01-28' }));
    expect(readProfile(vault.path)).toMatchObject({ role: 'curator', birthDate: '1924-01-28' });
    svc.saveUserProfile({ displayName: 'Studio', role: 'curator' });
    expect(readProfile(vault.path).birthDate).toBe('1924-01-28');
  });

  describe('changing the name', () => {
    const newName = { firstName: 'Marcel', secondName: 'Louis', surname: 'Broodthaers' };

    it('asks before renaming the folder, then renames it and follows the name', async () => {
      const created = await svc.createVault(input({ birthDate: '1924-01-28' }));
      const oldPath = created.vault.path;
      const newPath = path.join(parent, 'Marcel-Louis-Broodthaers_240128_teka');
      fs.writeFileSync(path.join(oldPath, 'notes.txt'), 'mine', 'utf8');
      const before = readProfile(oldPath);

      await expect(svc.saveVaultName({ name: newName })).rejects.toMatchObject({
        code: 'RENAME_NOT_CONFIRMED',
        folderName: 'Marcel-Louis-Broodthaers_240128_teka',
      });
      expect(fs.readdirSync(parent)).toEqual(['Marcel-Broodthaers_240128_teka']);
      expect(readProfile(oldPath)).toEqual(before);

      const saved = await svc.saveVaultName({ name: newName, renameFolder: true });
      expect(saved.folder).toBe('renamed');
      expect(fs.readdirSync(parent)).toEqual(['Marcel-Louis-Broodthaers_240128_teka']);
      expect(fs.readFileSync(path.join(newPath, 'notes.txt'), 'utf8')).toBe('mine');
      expect(svc.getOpenVaultRoot()).toBe(newPath.normalize('NFC'));
      expect(svc.getLastArchivePath()).toBe(newPath);
      expect(saved.state.vaults).toEqual([
        {
          id: saved.vault.id,
          path: newPath,
          label: 'Marcel-Louis-Broodthaers_240128_teka',
          artistName: 'Marcel Louis Broodthaers',
        },
      ]);
      expect(saved.state.activeVaultId).toBe(saved.vault.id);
      expect(readProfile(newPath)).toMatchObject({
        nameParts: { ...newName, pseudonym: '' },
        birthDate: '1924-01-28',
        artistProfile: { artistName: 'Marcel Louis Broodthaers' },
      });
    });

    it('keeps the typed name in the profile and the safe form in the folder', async () => {
      const typed = { firstName: 'Łukasz', surname: 'Kowalski' };
      const { vault } = await svc.createVault(input({ name: typed, birthDate: '1992-01-01' }));
      expect(fs.readdirSync(parent)).toEqual(['Lukasz-Kowalski_920101_teka']);
      expect(vault.artistName).toBe('Łukasz Kowalski');
      expect(readProfile(vault.path)).toMatchObject({
        nameParts: typed,
        artistProfile: { artistName: 'Łukasz Kowalski' },
      });

      // Another spelling of the same folder name: nothing to rename, so nothing to confirm.
      const plain = { firstName: 'Lukasz', surname: 'Kowalski' };
      const saved = await svc.saveVaultName({ name: plain });
      expect(saved.folder).toBe('unchanged');
      expect(fs.readdirSync(parent)).toEqual(['Lukasz-Kowalski_920101_teka']);
      expect(readProfile(vault.path)).toMatchObject({
        nameParts: plain,
        artistProfile: { artistName: 'Lukasz Kowalski' },
      });

      await expect(
        svc.saveVaultName({ name: { pseudonym: '山田' }, renameFolder: true }),
      ).rejects.toMatchObject({ code: 'NAME_NOT_USABLE' });

      await svc.saveVaultName({ name: { pseudonym: 'Zoë' }, renameFolder: true });
      expect(fs.readdirSync(parent)).toEqual(['Zoe_920101_teka']);
    });

    it('leaves a folder renamed by hand alone and still saves the name', async () => {
      const created = await svc.createVault(input());
      await svc.closeArchive();
      const handNamed = path.join(parent, 'my archive');
      fs.renameSync(created.vault.path, handNamed);
      await svc.addVault({ path: handNamed, replaceExisting: true });

      const saved = await svc.saveVaultName({ name: newName, renameFolder: true });
      expect(saved.folder).toBe('kept-hand-named');
      expect(fs.readdirSync(parent)).toEqual(['my archive']);
      expect(readProfile(handNamed).nameParts).toMatchObject(newName);
    });

    it('refuses a taken folder name, an empty name and a vault TEKA did not name', async () => {
      const created = await svc.createVault(input());
      const before = readProfile(created.vault.path);
      fs.mkdirSync(path.join(parent, 'marcel-louis-broodthaers_teka'));
      await expect(
        svc.saveVaultName({ name: newName, renameFolder: true }),
      ).rejects.toMatchObject({ code: 'VAULT_FOLDER_EXISTS' });
      await expect(
        svc.saveVaultName({ name: { firstName: 'Marcel' }, renameFolder: true }),
      ).rejects.toMatchObject({ code: 'SURNAME_REQUIRED' });
      expect(readProfile(created.vault.path)).toEqual(before);

      const opened = path.join(tmpRoot, 'opened');
      fs.mkdirSync(opened);
      await svc.addVault({ path: opened });
      await expect(svc.saveVaultName({ name: newName })).rejects.toMatchObject({
        code: 'VAULT_NOT_NAMED',
      });
    });

    it('puts the folder back when the vault does not open at its new path', async () => {
      const created = await svc.createVault(input());
      const stateBefore = svc.getVaultState();
      vi.spyOn(svc, 'rescanArchive').mockRejectedValueOnce(new Error('forced scan failure'));

      await expect(
        svc.saveVaultName({ name: newName, renameFolder: true }),
      ).rejects.toMatchObject({ code: 'RENAME_FAILED' });
      expect(fs.readdirSync(parent)).toEqual(['Marcel-Broodthaers_teka']);
      expect(svc.getOpenVaultRoot()).toBe(created.vault.path.normalize('NFC'));
      expect(svc.getVaultState()).toEqual(stateBefore);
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
    expect(await teka.saveVaultName({ name: { pseudonym: 'Pseudonym' } })).toMatchObject({
      ok: false,
      code: 'RENAME_NOT_CONFIRMED',
      folderName: 'Pseudonym_teka',
    });
    expect(await teka.createVault(undefined as unknown as CreateVaultInput)).toMatchObject({
      ok: false,
      code: 'FIRST_NAME_REQUIRED',
    });
  });
});
