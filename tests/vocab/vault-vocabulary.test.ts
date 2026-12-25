import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  EMPTY_VAULT_DEFAULTS,
  VAULT_STATE_SCHEMA_VERSION,
  VOCABULARY_FIELD_CAP,
  VaultVocabularyService,
  resolveLegacyVocabularyPath,
  resolveVaultStatePath,
  type VaultStateFile,
} from '../../src/core/vocab/vault-vocabulary';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function readState(vaultDir: string): VaultStateFile {
  return JSON.parse(fs.readFileSync(resolveVaultStatePath(vaultDir), 'utf8')) as VaultStateFile;
}

describe('Task 3: one synced vault state file (<vault>/.teka/vault.json) with vocabulary, defaults and recents', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let vaultSeq = 0;

  const freshVault = (): string => {
    vaultSeq += 1;
    const dir = path.join(tmpRoot, `vault-${vaultSeq}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  beforeAll(() => {
    tmpRoot = createTempDir('teka-vault-state-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('ranks session > vault recents/frequency > seeds, caps each field at 500, and never writes on open', async () => {
    const vaultDir = freshVault();
    const vocab = new VaultVocabularyService({ debounceMs: 20 });
    vocab.openVault(vaultDir);

    // Opening a vault must not create `.teka/`
    expect(fs.existsSync(path.join(vaultDir, '.teka'))).toBe(false);
    expect(vocab.suggest('venue', '', 5)).toEqual([]);

    vocab.recordCommittedValues([
      { field: 'venue', value: 'Galeria X' },
      { field: 'venue', value: 'Galeria X' },
      { field: 'venue', value: 'Galeria Y' },
      { field: 'medium', value: 'oil' },
      { field: 'medium', value: 'on canvas' },
    ]);
    expect(await vocab.flush()).toBe(true);

    const statePath = resolveVaultStatePath(vaultDir);
    expect(fs.existsSync(statePath)).toBe(true);
    expect(fs.existsSync(resolveLegacyVocabularyPath(vaultDir))).toBe(false);
    expect(fs.readdirSync(path.join(vaultDir, '.teka'))).toEqual(['vault.json']);

    const disk = readState(vaultDir);
    expect(disk.schemaVersion).toBe(VAULT_STATE_SCHEMA_VERSION);
    expect(disk.defaults).toEqual(EMPTY_VAULT_DEFAULTS);
    expect(disk.vocabulary.venue.some((e) => e.value === 'Galeria X' && e.count === 2)).toBe(true);
    expect(disk.recent.venue[0]).toBe('Galeria Y');
    expect(disk.recent.venue).toContain('Galeria X');
    expect(disk.vocabulary.medium.some((e) => e.value === 'on canvas')).toBe(true);

    // Single merged list: vault recents first, then frequency, then the static seeds.
    const hits = vocab.suggest('medium', '', 8);
    expect(hits[0]).toMatchObject({ value: 'on canvas', source: 'session' });
    expect(hits.map((h) => h.source)).toContain('seed');
    expect(vocab.suggest('venue', 'galeria', 5).map((h) => h.value)).toEqual([
      'Galeria Y',
      'Galeria X',
    ]);

    for (let i = 0; i < VOCABULARY_FIELD_CAP + 25; i += 1) {
      vocab.recordCommittedValues([{ field: 'city', value: `Miasto ${i}` }]);
    }
    await vocab.flush();
    expect(readState(vaultDir).vocabulary.city).toHaveLength(VOCABULARY_FIELD_CAP);

    vocab.closeVault();
  });

  it('merges a legacy .teka/vocabulary.json once, then removes it', () => {
    const vaultDir = freshVault();
    const legacyPath = resolveLegacyVocabularyPath(vaultDir);
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 1,
        fields: {
          venue: [{ value: 'Galeria Stara', count: 4, lastUsed: 1_700_000_000_000 }],
          medium: [{ value: 'oil', count: 2, lastUsed: 1_700_000_000_000 }],
        },
      }),
      'utf8',
    );

    const vocab = new VaultVocabularyService({ debounceMs: 20 });
    vocab.openVault(vaultDir);

    expect(fs.existsSync(legacyPath)).toBe(false);
    expect(fs.readdirSync(path.join(vaultDir, '.teka'))).toEqual(['vault.json']);

    const disk = readState(vaultDir);
    expect(disk.vocabulary.venue.some((e) => e.value === 'Galeria Stara' && e.count === 4)).toBe(
      true,
    );
    expect(vocab.suggest('venue', 'stara', 5)[0]).toMatchObject({
      value: 'Galeria Stara',
      source: 'vault',
      count: 4,
    });
    vocab.closeVault();
  });

  it('quarantines a corrupt file instead of overwriting it, preserves unknown keys, and round-trips defaults', async () => {
    const vaultDir = freshVault();
    const statePath = resolveVaultStatePath(vaultDir);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{ this is not json', 'utf8');

    const vocab = new VaultVocabularyService({ debounceMs: 20 });
    vocab.openVault(vaultDir);
    const quarantined = fs
      .readdirSync(path.dirname(statePath))
      .filter((name) => name.startsWith('vault.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
    expect(fs.existsSync(statePath)).toBe(false);

    vocab.recordCommittedValues([{ field: 'venue', value: 'Galeria Nowa' }]);
    await vocab.flush();
    expect(readState(vaultDir).vocabulary.venue[0].value).toBe('Galeria Nowa');
    vocab.closeVault();

    // Unknown keys survive a defaults round-trip.
    const otherDir = freshVault();
    const otherPath = resolveVaultStatePath(otherDir);
    fs.mkdirSync(path.dirname(otherPath), { recursive: true });
    fs.writeFileSync(
      otherPath,
      JSON.stringify({
        schemaVersion: 1,
        customKey: { keep: true },
        vocabulary: {},
        defaults: { defaultMedia: ['oil on canvas'] },
        recent: {},
      }),
      'utf8',
    );
    const second = new VaultVocabularyService({ debounceMs: 20 });
    second.openVault(otherDir);
    expect(second.getDefaults().defaultMedia).toEqual(['oil on canvas']);
    second.setDefaults({
      defaultTypes: ['painting'],
      creditTemplate: '© {artist}',
      requiredFields: ['title', 'medium'],
      viewKinds: ['front', 'detail'],
    });
    await second.flush();
    const merged = readState(otherDir);
    expect(merged.customKey).toEqual({ keep: true });
    expect(merged.defaults).toEqual({
      defaultMedia: ['oil on canvas'],
      defaultTypes: ['painting'],
      creditTemplate: '© {artist}',
      requiredFields: ['title', 'medium'],
      viewKinds: ['front', 'detail'],
    });
    second.closeVault();

    // Deleting the file is harmless: it is re-created on the next commit.
    const third = new VaultVocabularyService({ debounceMs: 20 });
    third.openVault(otherDir);
    fs.rmSync(otherPath);
    third.recordCommittedValues([{ field: 'venue', value: 'Po usunięciu' }]);
    await third.flush();
    expect(readState(otherDir).vocabulary.venue[0].value).toBe('Po usunięciu');
    third.closeVault();
  });

  it('keeps exactly one state file in the vault after a commit, and the SQLite index stays in the cache', async () => {
    const deliveryDir = path.join(tmpRoot, 'commit-delivery');
    const archiveDir = path.join(tmpRoot, 'commit-archive');
    const cacheDir = path.join(tmpRoot, 'commit-cache');
    const configDir = path.join(tmpRoot, 'commit-config');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(deliveryDir, 'IMG_01.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: '',
        defaultCountry: '',
      });
      await svc.openArchive(archiveDir);
      await svc.flushVaultVocabulary();

      const cards = await scanIncomingFolder(deliveryDir, platform);
      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(svc.getArtistProfile()),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Wystawa',
          venue: 'Galeria Zapasowa',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: {
              invNo: 'TK-26-VLT01',
              title: 'Stan',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'oil on canvas',
              artworkType: 'painting',
              artworkTypes: ['painting'],
              heightCm: 50,
              widthCm: 40,
              depthCm: null,
              dimensionsRaw: '50 × 40 cm',
              copyright: null,
            },
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await svc.executeIngest(planHandle.planId);
      await svc.flushVaultVocabulary();

      const tekaDir = path.join(archiveDir, '.teka');
      // D-148: the journal lives in local ops.sqlite now; only vault.json remains under .teka
      expect(fs.readdirSync(tekaDir).sort()).toEqual(['vault.json']);
      const state = readState(archiveDir);
      expect(state.schemaVersion).toBe(1);
      expect(state.vocabulary.venue.some((e) => e.value === 'Galeria Zapasowa')).toBe(true);
      expect(state.vocabulary.medium.some((e) => e.value === 'on canvas')).toBe(true);
      expect(state.defaults.creditTemplate).toBe('© {artist}');

      // The SQLite index is never placed inside the vault.
      const vaultEntries = fs.readdirSync(archiveDir, { withFileTypes: true }).map((e) => e.name);
      expect(vaultEntries.some((name) => name.endsWith('.sqlite') || name.endsWith('.db'))).toBe(
        false,
      );
      expect(svc.getIngestDefaults().creditTemplate).toBe('© {artist}');
    } finally {
      await svc.close();
    }
  }, 90_000);
});
