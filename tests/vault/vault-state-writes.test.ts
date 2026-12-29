import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmImport } from '../../src/core/import-session/copy';
import { createSession, setSource, setStage } from '../../src/core/import-session/service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { writeVaultProfile } from '../../src/core/profile/vault-profile';
import { scanArchiveDirectory, ScanRefusedError } from '../../src/core/scanner/scanner';
import { VaultLinkError } from '../../src/core/vault/root-guard';
import { readOrCreateVaultId, vaultStatePath } from '../../src/core/vault/vault-id';
import { VaultVocabularyService } from '../../src/core/vocab/vault-vocabulary';
import type { ImportContext } from '../../src/shared/import-context';
import type { ArtistProfile } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const ARTIST: ArtistProfile = {
  artistName: 'Marcel Broodthaers',
  defaultMedium: '',
  defaultMedia: [],
  defaultMediumParts: [],
  defaultTypes: [],
  defaultPhotographer: '',
  defaultCreditLine: '',
  defaultCreditTemplate: '',
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
  representedGalleries: [],
};

const CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: 'Marcel Broodthaers',
  venue: 'Example Gallery',
  year: '2026',
  untitledWord: 'untitled',
  withArtists: [],
  eventName: '',
  credit: '',
  city: 'Brussels',
  country: 'Belgium',
  curator: [],
};

/** What TEKA keeps in a vault may be written only into the vault that was opened. */
describe('writes into .teka', () => {
  let parent: string;
  let vault: string;
  let id: string;
  let vocabulary: VaultVocabularyService;

  beforeEach(() => {
    parent = createTempDir('teka-state-writes-');
    vault = path.join(parent, 'studio');
    fs.mkdirSync(vault);
    id = readOrCreateVaultId(vault);
    vocabulary = new VaultVocabularyService({ debounceMs: 60_000 });
    vocabulary.openVault(vault, { vaultId: id });
  });

  afterEach(() => {
    vocabulary.closeVault();
    vi.restoreAllMocks();
    cleanupTempDir(parent);
  });

  const readState = (root: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(vaultStatePath(root), 'utf8')) as Record<string, unknown>;
  const list = (dir: string): string[] => fs.readdirSync(dir).sort();

  it('ghost vault: a late flush does not bring back a folder that was moved away', () => {
    vocabulary.setDefaults({ creditTemplate: 'Example Gallery' });
    const moved = path.join(parent, 'atelier');
    fs.renameSync(vault, moved);
    expect(() => vocabulary.flushSync()).toThrow(VaultLinkError);
    expect(list(parent)).toEqual(['atelier']);

    // The change is not lost: it is written when the same vault opens at its new place.
    vocabulary.closeVault();
    vocabulary.openVault(moved, { vaultId: id });
    vocabulary.flushSync();
    expect(readState(moved)).toMatchObject({
      vaultId: id,
      defaults: { creditTemplate: 'Example Gallery' },
    });
  });

  it('ghost vault: saving the profile does not create the folder', () => {
    fs.renameSync(vault, path.join(parent, 'atelier'));
    expect(() =>
      writeVaultProfile(
        vault,
        {
          schemaVersion: 1,
          displayName: 'Marcel Broodthaers',
          role: 'artist',
          mainLanguage: 'en',
          secondLanguage: null,
          artistProfile: ARTIST,
        },
        ARTIST,
      ),
    ).toThrow(VaultLinkError);
    expect(list(parent)).toEqual(['atelier']);
  });

  it('foreign vault: a flush never writes this id, or these values, over another vault', () => {
    vocabulary.setDefaults({ creditTemplate: 'Example Gallery' });
    fs.renameSync(vault, path.join(parent, 'atelier'));
    fs.mkdirSync(vault);
    readOrCreateVaultId(vault);
    const stranger = fs.readFileSync(vaultStatePath(vault), 'utf8');
    expect(() => vocabulary.flushSync()).toThrow(VaultLinkError);
    expect(fs.readFileSync(vaultStatePath(vault), 'utf8')).toBe(stranger);

    // Nor do they reach the vault that is opened next.
    vocabulary.closeVault();
    vocabulary.openVault(vault);
    expect(vocabulary.getDefaults().creditTemplate).toBe('');
  });

  it('unreadable is not corrupt: a read error leaves vault.json where it is', () => {
    const statePath = vaultStatePath(vault);
    const before = fs.readFileSync(statePath, 'utf8');
    const read = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((target: fs.PathOrFileDescriptor, options: never) => {
      if (target === statePath) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return read(target, options);
    }) as typeof fs.readFileSync);
    vocabulary.setDefaults({ creditTemplate: 'Example Gallery' });
    expect(() => vocabulary.flushSync()).toThrow('EIO');
    expect(() => new VaultVocabularyService().openVault(vault)).toThrow('EIO');
    vi.restoreAllMocks();
    expect(list(path.dirname(statePath))).toEqual(['vault.json']);
    expect(fs.readFileSync(statePath, 'utf8')).toBe(before);
    expect(vocabulary.flushSync()).toBe(true);
    expect(readState(vault).vaultId).toBe(id);
  });

  it('keeps the bytes of a malformed vault.json, and the id survives the rewrite', () => {
    vocabulary.setDefaults({ creditTemplate: 'Example Gallery' });
    fs.writeFileSync(vaultStatePath(vault), '{"vaultId": "0b0e');
    expect(vocabulary.flushSync()).toBe(true);
    expect(readState(vault).vaultId).toBe(id);
    const kept = list(path.join(vault, '.teka')).filter((name) => name.includes('.corrupt-'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(vault, '.teka', kept[0]), 'utf8')).toBe('{"vaultId": "0b0e');
  });

  it('does not create a vault folder for an import that was already open', () => {
    const record = createSession({ vault, branch: 'studio', context: CONTEXT });
    const importsRoot = path.join(vault, 'imports');
    fs.renameSync(vault, path.join(parent, 'atelier'));
    expect(() => setStage(importsRoot, record.id, 'context')).toThrow();
    expect(() => createSession({ vault, branch: 'studio', context: CONTEXT })).toThrow();
    expect(list(parent)).toEqual(['atelier']);
  });

  it('stops an import copy when the vault goes away under it, and leaves the source alone', async () => {
    const delivery = path.join(parent, 'delivery');
    fs.mkdirSync(delivery);
    fs.writeFileSync(path.join(delivery, 'one.jpg'), await makeJpegBuffer(64, 48));
    fs.writeFileSync(path.join(delivery, 'two.jpg'), await makeJpegBuffer(80, 60));
    const record = createSession({ vault, branch: 'studio', context: CONTEXT });
    const importsRoot = path.join(vault, 'imports');
    setStage(importsRoot, record.id, 'context');
    setStage(importsRoot, record.id, 'source');
    setSource(importsRoot, record.id, delivery, 'folder');
    setStage(importsRoot, record.id, 'summary');

    const moved = path.join(parent, 'atelier');
    const copy = confirmImport(importsRoot, record.id, {
      onProgress: ({ phase, done }) => {
        if (phase === 'verifying' && done === 1 && fs.existsSync(vault)) fs.renameSync(vault, moved);
      },
    });
    await expect(copy).rejects.toThrow('The vault folder went away during the copy.');
    expect(list(parent)).toEqual(['atelier', 'delivery']);
    expect(list(delivery)).toEqual(['one.jpg', 'two.jpg']);
  });
});

describe('scanning a folder that cannot be read', () => {
  let parent: string;
  let vault: string;
  const platform = createDefaultPlatformAdapter();

  beforeEach(async () => {
    parent = createTempDir('teka-scan-refused-');
    vault = path.join(parent, 'studio');
    fs.mkdirSync(path.join(vault, '2026'), { recursive: true });
    fs.writeFileSync(path.join(vault, '2026', 'a.jpg'), await makeJpegBuffer(32, 24));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempDir(parent);
  });

  function failReaddir(folder: string, code: string): void {
    const readdir = fs.promises.readdir;
    vi.spyOn(fs.promises, 'readdir').mockImplementation((async (target: string, options: never) => {
      if (target === folder) throw Object.assign(new Error(code), { code });
      return readdir(target, options);
    }) as unknown as typeof fs.promises.readdir);
  }

  it('refuses a missing root instead of reporting an empty archive', async () => {
    await expect(scanArchiveDirectory(path.join(parent, 'gone'), platform)).rejects.toThrow(
      ScanRefusedError,
    );
  });

  it.each(['EACCES', 'EIO'])('refuses the scan when a subfolder answers %s', async (code) => {
    failReaddir(path.join(vault, '2026'), code);
    await expect(scanArchiveDirectory(vault, platform)).rejects.toMatchObject({
      folder: path.join(vault, '2026'),
    });
  });

  it('goes on when a subfolder was removed while the scan ran', async () => {
    failReaddir(path.join(vault, '2026'), 'ENOENT');
    expect(await scanArchiveDirectory(vault, platform)).toEqual([]);
  });
});
