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
  deriveShotId,
  duplicateVersion,
  listVersionIds,
  loadMaster,
  loadPortfolio,
  loadVersion,
  portfolioLockFilePath,
  portfolioMasterPath,
  portfolioVersionPath,
  portfolioVersionsDirPath,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio';
import { composeWorkSlides as composeDeck } from '../fixtures/portfolio/work-slides';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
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

  it('M5: hidden photo stays hidden after adding a master file when saved with shotFilesById', () => {
    const state = loadPortfolio(vault);
    const webFile = {
      imageRole: 'web' as const,
      imageDataHash: 'jpeg-scan:web-only-1',
      xmpDocId: 'xmp.did:web-only-1',
      originalDocumentId: 'xmp.did:raw-orig-1',
    };
    const webShotId = deriveShotId([webFile])!;

    // requireShotRefs refuses saving an unanchored hidden photo.
    expect(() =>
      saveVersion(
        vault,
        { ...state.versions[0].data, hiddenShots: [webShotId] },
        { requireShotRefs: true },
      ),
    ).toThrow(PortfolioSchemaError);

    // Saving with shotFilesById records durable anchor in Master.shotRefs automatically.
    const savedVer = saveVersion(
      vault,
      { ...state.versions[0].data, hiddenShots: [webShotId] },
      { shotFilesById: { [webShotId]: [webFile] }, requireShotRefs: true },
    );
    const masterAfter = loadMaster(vault)!;
    expect(masterAfter.data.shotRefs?.[webShotId]).toEqual({
      documentIds: ['xmp.did:web-only-1'],
      contentHashes: ['img:jpeg-scan:web-only-1'],
      originalDocumentIds: ['xmp.did:raw-orig-1'],
    });

    // Now add a master TIFF sharing originalDocumentId (derived ID changes!).
    const baseFile = {
      rawFsPath: '/srv/private/work.jpg',
      canonicalNfcPath: '/srv/private/work.jpg',
      relativeNfcPath: '2025/work.jpg',
      parentDirNfc: '/srv/private',
      logicalParentDirNfc: '/srv/private',
      fileNameNfc: 'work.jpg',
      extension: '.jpg',
      assetRole: 'work_stack' as const,
      mediaFamily: 'raster' as const,
      pixelWidth: 1600,
      pixelHeight: 2000,
      stDev: 1,
      stIno: 1,
      stSize: 1000,
      stMtimeMs: 1_700_000_000_000,
      isDataless: false,
      pdq: null,
      headTailHash: null,
      xmpInstanceId: null,
      stackOrder: null,
      indexedAt: 1_700_000_000_000,
    };
    const metaJson = JSON.stringify({
      assetType: 'artwork',
      artworks: [{ invNo: 'INV-1', title: 'W', creator: null, year: '2025', medium: null, heightCm: null, widthCm: null, depthCm: null, dimensionsRaw: null, copyright: null }],
      destinations: ['portfolio'],
      derivedFrom: { originalDocumentId: 'xmp.did:raw-orig-1' },
    });
    const snapshot = buildPortfolioSnapshot({
      artworks: [
        {
          artworkInvNo: 'INV-1',
          title: 'W',
          creator: 'Marcel Broodthaers',
          creators: ['Marcel Broodthaers'],
          year: '2025',
          dimensionsRaw: null,
          heightCm: null,
          widthCm: null,
          depthCm: null,
          medium: null,
          media: [],
          copyright: null,
          stackCount: 1,
          folderPathNfc: '/srv/private',
          thumbnailFile: null,
          thumbnailVariant: null,
          events: [],
        },
      ],
      stacks: [
        {
          shotKey: 'sk-1',
          baseName: 'work',
          displayTitle: 'work',
          logicalParentDirNfc: '/srv/private',
          relativeFolderNfc: '2025',
          year: '2025',
          assetRole: 'work_stack',
          files: [
            {
              ...baseFile,
              fileId: 'f-master',
              shotKey: 'sk-1',
              imageRole: 'master',
              extension: '.tif',
              fileNameNfc: 'work.tif',
              imageDataHash: 'raw-pixels:master-added',
              xmpDocId: 'xmp.did:master-added',
              metadataJson: metaJson,
            },
            {
              ...baseFile,
              fileId: 'f-web',
              shotKey: 'sk-1',
              imageRole: 'web',
              imageDataHash: webFile.imageDataHash,
              xmpDocId: webFile.xmpDocId,
              metadataJson: metaJson,
            },
          ],
          previewFile: null,
          hasJpeg: true,
          hasMaster: true,
          hasRaw: false,
          hasCloudOnlyFiles: false,
          totalSizeBytes: 2000,
          latestMtimeMs: 1_700_000_000_000,
          parsed: { year: '2025', title: 'W', dimensionsRaw: null, shotVariant: null, venue: null },
          metadata: null,
        },
      ],
      shotRefs: masterAfter.data.shotRefs,
    });

    expect(snapshot.works[0].shots[0].id).toBe(webShotId);
    const deck = composeDeck({ snapshot, master: masterAfter.data, version: savedVer.data });
    expect(deck.slides).toEqual([]);
    expect(deck.warnings.some((w) => w.kind === 'work-without-photos')).toBe(true);
  });

  it('concurrency: enforces requireExpectedRevision, rejects held external locks, recovers stale locks, keeps locks out of vault', () => {
    const initial = loadPortfolio(vault);
    const verPath = portfolioVersionPath(vault, 'full-portfolio');
    const lockPath = portfolioLockFilePath(verPath);
    expect(lockPath.startsWith(vault)).toBe(false);

    // requireExpectedRevision rejects blind overwrites of existing files.
    expect(() =>
      saveVersion(
        vault,
        { ...initial.versions[0].data, name: 'No Rev' },
        { requireExpectedRevision: true },
      ),
    ).toThrow(PortfolioConflictError);

    // Matching expectedRevision succeeds.
    const saved = saveVersion(
      vault,
      { ...initial.versions[0].data, name: 'With Rev' },
      { expectedRevision: initial.versions[0].revision, requireExpectedRevision: true },
    );
    expect(saved.data.name).toBe('With Rev');

    // Held fresh lock throws PortfolioConflictError without modifying file.
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, '999999:fresh\n');
    try {
      expect(() =>
        saveVersion(vault, { ...saved.data, name: 'Blocked' }, { expectedRevision: saved.revision }),
      ).toThrow(PortfolioConflictError);
      expect(loadVersion(vault, 'full-portfolio')!.data.name).toBe('With Rev');
    } finally {
      fs.rmSync(lockPath, { force: true });
    }

    // Stale lock (>10s old) is recovered cleanly.
    fs.writeFileSync(lockPath, '999999:stale\n');
    const past = new Date(Date.now() - 20_000);
    fs.utimesSync(lockPath, past, past);
    const recovered = saveVersion(
      vault,
      { ...saved.data, name: 'Recovered' },
      { expectedRevision: saved.revision },
    );
    expect(recovered.data.name).toBe('Recovered');
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.readdirSync(portfolioVersionsDirPath(vault)).some((f) => f.includes('.lock'))).toBe(
      false,
    );
  });
});
