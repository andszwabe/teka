import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PortfolioConflictError,
  PortfolioCorruptFileError,
  PortfolioNewerSchemaError,
  PortfolioSchemaError,
  createDefaultVersion,
  createVersion,
  deleteVersion,
  duplicateVersion,
  listVersionIds,
  loadMaster,
  loadPortfolio,
  loadVersion,
  portfolioMasterPath,
  portfolioVersionPath,
  portfolioVersionsDirPath,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio';
import { VaultLinkError } from '../../src/core/vault/root-guard';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('portfolio durable storage (.teka/portfolios/)', () => {
  let parent: string;
  let vault: string;

  beforeEach(() => {
    parent = createTempDir('teka-portfolio-store-');
    vault = path.join(parent, 'vault');
    fs.mkdirSync(vault);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupTempDir(parent);
  });

  it('creates Master and default "Full portfolio" version on first use only', () => {
    const first = loadPortfolio(vault);
    expect(first.master.created).toBe(true);
    expect(first.master.readOnly).toBe(false);
    expect(first.master.data.order).toEqual([]);
    expect(first.versions).toHaveLength(1);
    expect(first.versions[0].created).toBe(true);
    expect(first.versions[0].data.id).toBe('full-portfolio');
    expect(first.versions[0].data.name).toBe('Full portfolio');
    expect(first.versions[0].data.selection).toEqual({ mode: 'follow', ids: [] });
    expect(first.corruptVersions).toEqual([]);
    expect(fs.existsSync(portfolioMasterPath(vault))).toBe(true);
    expect(fs.existsSync(portfolioVersionPath(vault, 'full-portfolio'))).toBe(true);

    const second = loadPortfolio(vault);
    expect(second.master.created).toBe(false);
    expect(second.versions[0].created).toBe(false);

    // Deleting Full portfolio when another version exists must NOT recreate Full portfolio.
    createVersion(vault, { name: 'Example Gallery' });
    expect(deleteVersion(vault, 'full-portfolio')).toBe(true);
    const afterDelete = loadPortfolio(vault);
    expect(afterDelete.versions.map((v) => v.data.id)).toEqual(['example-gallery']);
  });

  it('round-trips unknown fields on disk across shallow-cloned saves', () => {
    loadPortfolio(vault);
    const masterPath = portfolioMasterPath(vault);
    const masterRaw = JSON.parse(fs.readFileSync(masterPath, 'utf8')) as Record<string, unknown>;
    masterRaw.futureMasterKey = { artist: 'Marcel Broodthaers' };
    (masterRaw.intro as Record<string, unknown>).futureIntroKey = 'keep-intro';
    fs.writeFileSync(masterPath, `${JSON.stringify(masterRaw, null, 2)}\n`);

    const loadedMaster = loadMaster(vault)!;
    saveMaster(vault, { ...loadedMaster.data, order: ['INV-1'] });
    const masterAfter = JSON.parse(fs.readFileSync(masterPath, 'utf8')) as Record<string, unknown>;
    expect(masterAfter.order).toEqual(['INV-1']);
    expect(masterAfter.futureMasterKey).toEqual({ artist: 'Marcel Broodthaers' });
    expect((masterAfter.intro as Record<string, unknown>).futureIntroKey).toBe('keep-intro');

    const versionPath = portfolioVersionPath(vault, 'full-portfolio');
    const verRaw = JSON.parse(fs.readFileSync(versionPath, 'utf8')) as Record<string, unknown>;
    verRaw.futureVersionKey = 'keep-version';
    fs.writeFileSync(versionPath, `${JSON.stringify(verRaw, null, 2)}\n`);

    const loadedVer = loadVersion(vault, 'full-portfolio')!;
    saveVersion(vault, { ...loadedVer.data, name: 'All Works' });
    const verAfter = JSON.parse(fs.readFileSync(versionPath, 'utf8')) as Record<string, unknown>;
    expect(verAfter.name).toBe('All Works');
    expect(verAfter.futureVersionKey).toBe('keep-version');
  });

  it('backs up corrupt JSON and invalid schema-1 files without overwriting, and isolates corrupt versions', () => {
    loadPortfolio(vault);
    const masterPath = portfolioMasterPath(vault);
    const truncated = '{"schema":1,"order":["INV-';
    fs.writeFileSync(masterPath, truncated);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(() => loadMaster(vault)).toThrow(PortfolioCorruptFileError);
      expect(fs.readFileSync(masterPath, 'utf8')).toBe(truncated);
      const backups = fs
        .readdirSync(path.dirname(masterPath))
        .filter((f) => f.startsWith('master.json.corrupt-'));
      expect(backups).toHaveLength(1);
    }

    // Restore valid master and make the sole version corrupt -> loadPortfolio must NOT recreate default version over it.
    fs.writeFileSync(
      masterPath,
      JSON.stringify({
        schema: 1,
        order: [],
        excludedShots: [],
        intro: { heading: '', body: '', contact: '' },
        settings: {},
      }),
    );
    const versionPath = portfolioVersionPath(vault, 'full-portfolio');
    const badSchema1 = JSON.stringify({ schema: 1, id: 'full-portfolio', name: '' });
    fs.writeFileSync(versionPath, badSchema1);

    const healthy = createVersion(vault, { name: 'Example Gallery' });
    const state = loadPortfolio(vault);
    expect(state.versions.map((v) => v.data.id)).toEqual([healthy.data.id]);
    expect(state.corruptVersions).toHaveLength(1);
    expect(state.corruptVersions[0].id).toBe('full-portfolio');
    expect(state.corruptVersions[0].backupPath).toContain('.corrupt-');
    expect(fs.readFileSync(versionPath, 'utf8')).toBe(badSchema1);

    // Also verify no default version is auto-created when ONLY a corrupt version exists.
    deleteVersion(vault, healthy.data.id);
    const onlyCorrupt = loadPortfolio(vault);
    expect(onlyCorrupt.versions).toEqual([]);
    expect(onlyCorrupt.corruptVersions).toHaveLength(1);
    expect(fs.readdirSync(portfolioVersionsDirPath(vault)).filter((f) => f.endsWith('.json'))).toEqual([
      'full-portfolio.json',
    ]);
  });

  it('does not label I/O read errors as corrupt or create .corrupt-* backups', () => {
    loadPortfolio(vault);
    const masterPath = portfolioMasterPath(vault);
    const before = fs.readFileSync(masterPath, 'utf8');
    const originalRead = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((
      target: fs.PathOrFileDescriptor,
      options: never,
    ) => {
      if (target === masterPath) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return originalRead(target, options);
    }) as typeof fs.readFileSync);

    expect(() => loadMaster(vault)).toThrow(/Cannot read/);
    vi.restoreAllMocks();
    expect(fs.readFileSync(masterPath, 'utf8')).toBe(before);
    expect(
      fs.readdirSync(path.dirname(masterPath)).filter((f) => f.includes('.corrupt-')),
    ).toEqual([]);
  });

  it('opens newer schema files read-only and refuses save/delete/duplicate', () => {
    loadPortfolio(vault);
    const masterPath = portfolioMasterPath(vault);
    const newerMaster = JSON.stringify({ schema: 2, order: ['INV-1'] });
    fs.writeFileSync(masterPath, newerMaster);

    const loadedMaster = loadMaster(vault)!;
    expect(loadedMaster.readOnly).toBe(true);
    expect(loadedMaster.schema).toBe(2);
    expect(() =>
      saveMaster(vault, { ...loadedMaster.data, schema: 1 }),
    ).toThrow(PortfolioNewerSchemaError);
    expect(fs.readFileSync(masterPath, 'utf8')).toBe(newerMaster);

    const versionPath = portfolioVersionPath(vault, 'full-portfolio');
    const newerVersion = JSON.stringify({
      schema: 3,
      id: 'full-portfolio',
      name: 'Future Full',
      selection: { mode: 'follow', ids: [] },
    });
    fs.writeFileSync(versionPath, newerVersion);

    const loadedVer = loadVersion(vault, 'full-portfolio')!;
    expect(loadedVer.readOnly).toBe(true);
    expect(loadedVer.schema).toBe(3);
    expect(() =>
      saveVersion(vault, createDefaultVersion('full-portfolio', 'Overwrite')),
    ).toThrow(PortfolioNewerSchemaError);
    expect(() => deleteVersion(vault, 'full-portfolio')).toThrow(PortfolioNewerSchemaError);
    expect(() => duplicateVersion(vault, 'full-portfolio', 'Copy')).toThrow(
      PortfolioNewerSchemaError,
    );
    expect(fs.readFileSync(versionPath, 'utf8')).toBe(newerVersion);
  });

  it('keeps previous file intact and leaves no temp file on interrupted write; ignores leftover temps', () => {
    loadPortfolio(vault);
    const verPath = portfolioVersionPath(vault, 'full-portfolio');
    const previous = fs.readFileSync(verPath, 'utf8');
    const staleTmp = path.join(
      portfolioVersionsDirPath(vault),
      'full-portfolio.json.tmp-deadbeef',
    );
    fs.writeFileSync(staleTmp, '{"partial":');
    expect(listVersionIds(vault)).toEqual(['full-portfolio']);

    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated crash before rename');
    });
    expect(() =>
      saveVersion(vault, { ...loadVersion(vault, 'full-portfolio')!.data, name: 'Should Fail' }),
    ).toThrow('simulated crash before rename');
    expect(fs.readFileSync(verPath, 'utf8')).toBe(previous);
    expect(
      fs.readdirSync(portfolioVersionsDirPath(vault)).filter((f) => f.includes('.tmp-')),
    ).toEqual(['full-portfolio.json.tmp-deadbeef']);

    // Succeeding write replaces cleanly and sweeps stale temp file.
    saveVersion(vault, { ...loadVersion(vault, 'full-portfolio')!.data, name: 'Renamed' });
    expect(loadVersion(vault, 'full-portfolio')!.data.name).toBe('Renamed');
    expect(
      fs.readdirSync(portfolioVersionsDirPath(vault)).filter((f) => f.includes('.tmp-')),
    ).toEqual([]);
  });

  it('detects external changes via expectedRevision and avoids silent overwrites', () => {
    const initial = loadPortfolio(vault);
    const other = loadVersion(vault, 'full-portfolio')!;
    saveVersion(vault, { ...other.data, name: 'Updated Elsewhere' });

    expect(() =>
      saveVersion(
        vault,
        { ...initial.versions[0].data, name: 'Stale Write' },
        { expectedRevision: initial.versions[0].revision },
      ),
    ).toThrow(PortfolioConflictError);
    expect(loadVersion(vault, 'full-portfolio')!.data.name).toBe('Updated Elsewhere');
  });

  it('refuses to create a ghost vault folder when the vault moved away', () => {
    const moved = path.join(parent, 'moved-vault');
    fs.renameSync(vault, moved);
    expect(() => loadPortfolio(vault)).toThrow(VaultLinkError);
    expect(fs.readdirSync(parent)).toEqual(['moved-vault']);
  });

  it('creates, duplicates, deletes versions and rejects path traversal version ids', () => {
    loadPortfolio(vault);
    expect(() => portfolioVersionPath(vault, '../escape')).toThrow(PortfolioSchemaError);

    const created = createVersion(vault, {
      name: 'Żółć — Example Gallery',
      settings: { background: '#F7F6F3' },
    });
    expect(created.data.id).toBe('zolc-example-gallery');
    expect(() => createVersion(vault, { name: 'Dup', id: 'zolc-example-gallery' })).toThrow(
      /already exists/,
    );

    const dup = duplicateVersion(vault, created.data.id, 'Copy of Show');
    expect(dup.data.id).toBe('copy-of-show');
    expect(dup.data.settings.background).toBe('#F7F6F3');
    expect(listVersionIds(vault)).toEqual(['copy-of-show', 'full-portfolio', 'zolc-example-gallery']);

    expect(deleteVersion(vault, 'copy-of-show')).toBe(true);
    expect(deleteVersion(vault, 'copy-of-show')).toBe(false);
    expect(() => duplicateVersion(vault, 'missing-id', 'Nope')).toThrow(/does not exist/);
  });
});
