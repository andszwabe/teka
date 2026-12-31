import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, make16BitTiffBuffer, makeJpegBuffer } from '../fixtures/helpers';

describe('Phase 2 Tasks 2 & 3: Vaults, safe switching, and vault-wide collection view', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p2-t2-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('migrates legacy preferences.json (lastArchivePath without vaults) additively and idempotently', async () => {
    const cacheDir = path.join(tmpRoot, 'cache-migrate');
    const configDir = path.join(tmpRoot, 'config-migrate');
    const vaultDir = path.join(tmpRoot, 'katarzyna-studio');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    fs.writeFileSync(
      path.join(cacheDir, 'preferences.json'),
      JSON.stringify({ lastArchivePath: vaultDir, appSettings: { gridColumns: 6 } }, null, 2),
      'utf8',
    );

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const s1 = svc.getVaultState();
      const s2 = svc.getVaultState();
      expect(s1).toEqual(s2);
      expect(s1.vaults).toHaveLength(1);
      expect(s1.vaults[0].path).toBe(path.resolve(vaultDir));
      expect(s1.vaults[0].label).toBe('katarzyna-studio');
      expect(s1.activeVaultId).toBe(s1.vaults[0].id);
      expect(svc.getAppSettings().gridColumns).toBe(6);
    } finally {
      await svc.close();
    }
  });

  it('switches vaults cleanly, keeps previous vault open on failed switch, and removeVault never deletes files', async () => {
    const cacheDir = path.join(tmpRoot, 'cache-switch');
    const configDir = path.join(tmpRoot, 'config-switch');
    const vaultA = path.join(tmpRoot, 'vault-alpha');
    const vaultB = path.join(tmpRoot, 'vault-beta');
    const workA = path.join(vaultA, '2026', '26_alfa_50x60cm');
    const workB = path.join(vaultB, '2025', '25_beta_70x90cm');
    fs.mkdirSync(workA, { recursive: true });
    fs.mkdirSync(workB, { recursive: true });
    const fileA = path.join(workA, '26_alfa_50x60cm_crop.jpg');
    const fileB = path.join(workB, '25_beta_70x90cm_crop.jpg');
    fs.writeFileSync(fileA, await makeJpegBuffer(120, 90));
    fs.writeFileSync(fileB, await makeJpegBuffer(120, 90));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      // Gallerist adds Vault A and Vault B
      const resA = await svc.addVault({
        path: vaultA,
        label: 'Alpha Studio',
        artistName: 'Katarzyna Kobro',
      });
      expect(resA.summary.totalStacks).toBe(1);
      expect(resA.state.activeVaultId).toBe(resA.vault.id);

      const resB = await svc.addVault({
        path: vaultB,
        label: 'Beta Studio',
        artistName: 'Jan Kowalski',
      });
      expect(resB.summary.totalStacks).toBe(1);
      expect(resB.state.vaults).toHaveLength(2);
      expect(resB.state.activeVaultId).toBe(resB.vault.id);
      expect(svc.listStacks({ viewMode: 'artworks' })[0].baseName).toBe('25_beta_70x90cm_crop');

      // Switch back to Vault A cleanly
      const swA = await svc.switchVault(resA.vault.id);
      expect(swA.state.activeVaultId).toBe(resA.vault.id);
      expect(swA.summary.archiveRootNfc).toBe(path.resolve(vaultA));
      expect(svc.listStacks({ viewMode: 'artworks' })[0].baseName).toBe('26_alfa_50x60cm_crop');

      // Simulate broken vault target (deleted folder) — switching must fail AND keep Vault A open!
      const missingDir = path.join(tmpRoot, 'vault-deleted');
      fs.mkdirSync(missingDir, { recursive: true });
      const resMissing = await svc.addVault({ path: missingDir, label: 'Ghost Vault' });
      await svc.switchVault(resA.vault.id);
      fs.rmSync(missingDir, { recursive: true, force: true });

      await expect(svc.switchVault(resMissing.vault.id)).rejects.toThrow(/is not there/i);
      // Vault A must still be open, intact, and active!
      expect(svc.getSummary()?.archiveRootNfc).toBe(path.resolve(vaultA));
      expect(svc.getVaultState().activeVaultId).toBe(resA.vault.id);
      expect(svc.listStacks({ viewMode: 'artworks' })).toHaveLength(1);
      expect(svc.listStacks({ viewMode: 'artworks' })[0].baseName).toBe('26_alfa_50x60cm_crop');

      // Update label & artistName
      const updated = svc.updateVault(resA.vault.id, {
        label: 'Alpha Archive',
        artistName: 'K. Kobro',
      });
      expect(updated.vaults.find((v) => v.id === resA.vault.id)).toMatchObject({
        label: 'Alpha Archive',
        artistName: 'K. Kobro',
      });

      // Remove Vault B — must ONLY forget it from preferences and NEVER touch files on disk!
      const remB = await svc.removeVault(resB.vault.id);
      expect(remB.state.vaults.some((v) => v.id === resB.vault.id)).toBe(false);
      expect(fs.existsSync(fileB)).toBe(true);
      expect(fs.existsSync(fileA)).toBe(true);

      // Opening another vault keeps previously remembered vaults on this computer (even with replaceExisting: true)
      const replaced = await svc.addVault({
        path: vaultB,
        label: 'Solo Replacement',
        replaceExisting: true,
      });
      expect(replaced.state.vaults).toHaveLength(3);
      expect(replaced.state.vaults.map((v) => v.label)).toEqual([
        'Alpha Archive',
        'Ghost Vault',
        'Solo Replacement',
      ]);
      expect(replaced.state.activeVaultId).toBe(replaced.vault.id);
      expect(fs.existsSync(fileA)).toBe(true);
    } finally {
      await svc.close();
    }
  });

  it('Artworks collection view spans all folders with year counts and full filter support while Folders view remains unchanged', async () => {
    const cacheDir = path.join(tmpRoot, 'cache-collection');
    const configDir = path.join(tmpRoot, 'config-collection');
    const vaultDir = path.join(tmpRoot, 'vault-collection');

    const w2026 = path.join(vaultDir, '2026', '26_poranek_100x120cm');
    const w2025 = path.join(vaultDir, '2025', '25_noc_80x100cm');
    const ex2026 = path.join(vaultDir, '2026', '26_repassage_wystawa');
    const misc = path.join(vaultDir, 'unsorted');
    fs.mkdirSync(w2026, { recursive: true });
    fs.mkdirSync(w2025, { recursive: true });
    fs.mkdirSync(ex2026, { recursive: true });
    fs.mkdirSync(misc, { recursive: true });

    // 2026 artwork with JPEG
    fs.writeFileSync(path.join(w2026, '26_poranek_100x120cm_crop.jpg'), await makeJpegBuffer(120, 90));
    // 2025 artwork missing JPEG (master TIFF only)
    fs.writeFileSync(path.join(w2025, '25_noc_80x100cm_crop.tif'), await make16BitTiffBuffer(100, 80));
    // 2026 exhibition view
    fs.writeFileSync(path.join(ex2026, '26_wystawa_install_01.jpg'), await makeJpegBuffer(120, 90));
    // Undated unclassified file
    fs.writeFileSync(path.join(misc, 'sketch_01.jpg'), await makeJpegBuffer(120, 90));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const { summary } = await svc.addVault({ path: vaultDir, label: 'Collection Vault' });

      // Tag medium on 2026 artwork and eventKind on 2026 exhibition view
      const all = svc.listStacks({});
      const s2026 = all.find((s) => s.baseName === '26_poranek_100x120cm_crop')!;
      const sEx = all.find((s) => s.baseName === '26_wystawa_install_01')!;

      await svc.saveStackMetadata(s2026.shotKey, {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: generateArtworkInvNo('2026'),
            title: 'Poranek',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 100,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '100 × 120 cm',
            copyright: null,
          },
        ],
        eventTitle: null,
        eventKind: null,
        showKind: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      await svc.saveStackMetadata(sEx.shotKey, {
        assetType: 'view',
        shotVariant: 'install',
        artworks: [],
        eventTitle: 'Wystawa',
        eventKind: 'gallery',
        showKind: 'solo',
        venue: 'Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      const refreshedSummary = svc.getSummary()!;
      expect(summary.totalStacks).toBe(4);
      expect(refreshedSummary.yearCounts).toEqual({ '2026': 2, '2025': 1, Undated: 1 });

      // Artworks collection view returns ALL stacks across ALL folders even if a folderPathNfc is supplied
      const collectionAll = svc.listStacks({ viewMode: 'artworks', folderPathNfc: w2026 });
      expect(collectionAll).toHaveLength(4);

      // Existing filters work on the Artworks collection view:
      expect(svc.listStacks({ viewMode: 'artworks', year: '2026' })).toHaveLength(2);
      expect(svc.listStacks({ viewMode: 'artworks', assetRole: 'work_stack' })).toHaveLength(2);
      expect(svc.listStacks({ viewMode: 'artworks', medium: 'Olej na płótnie' })).toHaveLength(1);
      expect(svc.listStacks({ viewMode: 'artworks', eventKind: 'gallery' })).toHaveLength(1);
      expect(svc.listStacks({ viewMode: 'artworks', missingJpegOnly: true })).toHaveLength(1);

      // Explicit folderPathNfc still scopes strictly when viewMode is not 'artworks'
      const folderScoped = svc.listStacks({ viewMode: 'other_files', folderPathNfc: w2026 });
      expect(folderScoped).toHaveLength(0);
      const allScoped = svc.listStacks({ folderPathNfc: w2026 });
      expect(allScoped).toHaveLength(1);
      expect(allScoped[0].baseName).toBe('26_poranek_100x120cm_crop');
    } finally {
      await svc.close();
    }
  });
});
