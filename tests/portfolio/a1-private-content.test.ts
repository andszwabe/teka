import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }));

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  createVersion,
  loadMaster,
  saveMaster,
} from '../../src/core/portfolio/store';
import { PortfolioService } from '../../src/electron/portfolio/service';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  EventSummary,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

const ROOT = '/srv/example';

function makeFile(fileId: string, folder: string, overrides: Partial<FileRecord> = {}): FileRecord {
  const fileName = overrides.fileNameNfc ?? `${fileId}.jpg`;
  return {
    fileId,
    shotKey: fileId,
    rawFsPath: `${folder}/${fileName}`,
    canonicalNfcPath: `${folder}/${fileName}`,
    relativeNfcPath: fileName,
    parentDirNfc: folder,
    logicalParentDirNfc: folder,
    fileNameNfc: fileName,
    extension: path.extname(fileName),
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 1600,
    pixelHeight: 2000,
    stDev: 1,
    stIno: 1,
    stSize: 1000,
    stMtimeMs: 1,
    isDataless: false,
    imageDataHash: `hash-${fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: `xmp.did:${fileId}`,
    xmpInstanceId: null,
    stackOrder: null,
    metadataJson: null,
    indexedAt: 1,
    ...overrides,
  };
}

function makeStack(
  shotKey: string,
  folder: string,
  files: FileRecord[],
  invNo: string | null,
): ImageStack {
  const metadata = invNo
    ? ({
        assetType: 'artwork',
        artworks: [{ invNo }],
        destinations: ['portfolio'],
      } as unknown as DualLayerMetadata)
    : null;
  return {
    shotKey,
    baseName: shotKey,
    displayTitle: shotKey,
    logicalParentDirNfc: folder,
    relativeFolderNfc: folder.slice(ROOT.length + 1),
    year: '2025',
    assetRole: invNo ? 'work_stack' : 'accompanying_text',
    files: files.map((f) => ({ ...f, shotKey })),
    previewFile: files[0],
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1000,
    latestMtimeMs: 1,
    parsed: { year: '2025', title: shotKey, dimensionsRaw: null, shotVariant: null, venue: null },
    metadata,
    stackOrder: null,
  };
}

function makeWork(invNo: string, folder: string): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title: `Untitled ${invNo}`,
    creator: 'Marcel Broodthaers',
    year: '2025',
    dimensionsRaw: null,
    heightCm: null,
    widthCm: null,
    depthCm: null,
    medium: 'oil',
    media: ['oil'],
    copyright: null,
    stackCount: 1,
    folderPathNfc: folder,
    thumbnailFile: null,
    thumbnailVariant: null,
    events: [],
  } as unknown as ArtworkSummary;
}

describe('A1 private content stays out of the portfolio', () => {
  let tmp: string;
  let vaultRoot: string;
  let works: ArtworkSummary[];
  let events: EventSummary[];
  let stacks: ImageStack[];
  let texts: Map<string, string>;
  let service: PortfolioService;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-a1-'));
    vaultRoot = path.join(tmp, 'vault');
    fs.mkdirSync(vaultRoot);
    works = [];
    events = [];
    stacks = [];
    texts = new Map();
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmp, 'cache'),
      configBaseDirOverride: path.join(tmp, 'data'),
    });
    service = new PortfolioService({
      getOpenVaultRoot: () => vaultRoot,
      getPlatform: () => platform,
      assertVaultWritable: async () => undefined,
      getExifTool: () => undefined,
      listArtworks: () => works,
      listEvents: () => events,
      listStacks: () => stacks,
      getArtistProfile: () => ({ artistName: 'Marcel Broodthaers' }),
      getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
      readTextSnippet: async (fileId: string) => ({ content: texts.get(fileId) ?? '' }),
    } as unknown as ArchiveService);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function load() {
    const reply = await service.load();
    if (!reply.ok) throw new Error(reply.message);
    return reply.data;
  }

  describe('hidden and excluded photos', () => {
    const folder = `${ROOT}/one`;
    const first = makeFile('first', folder);
    const second = makeFile('second', folder);

    beforeEach(() => {
      works = [makeWork('W-1', folder)];
      stacks = [
        makeStack('first', folder, [first], 'W-1'),
        makeStack('second', folder, [second], 'W-1'),
      ];
    });

    /** Adds a master to the first photo and re-edits the second one's pixels. */
    function changePhotos(): void {
      stacks = [
        makeStack(
          'first',
          folder,
          [first, makeFile('first-master', folder, { imageRole: 'master' })],
          'W-1',
        ),
        makeStack('second', folder, [{ ...second, imageDataHash: 'hash-edited' }], 'W-1'),
      ];
    }

    async function shotIds(): Promise<string[]> {
      return (await load()).snapshot.works[0].shots.map((s) => s.id).sort();
    }

    it('would lose the id of a photo that gains a master without an anchor', async () => {
      const before = await shotIds();
      changePhotos();
      expect(await shotIds()).not.toEqual(before);
    });

    it('keeps them after a save through the service', async () => {
      const before = await shotIds();
      const loaded = await load();
      const [a, b] = before;

      const version = await service.saveVersion(
        { ...loaded.versions[0].data, hiddenShots: [a] },
        { expectedRevision: loaded.versions[0].revision },
      );
      expect(version.ok).toBe(true);
      // The window still holds the revision from before the version save added anchors.
      const master = await service.saveMaster(
        { ...loaded.master.data, excludedShots: [b] },
        { expectedRevision: loaded.master.revision },
      );
      expect(master.ok).toBe(true);
      const refs = loadMaster(vaultRoot)?.data.shotRefs ?? {};
      expect(Object.keys(refs).sort()).toEqual(before);

      changePhotos();
      expect(await shotIds()).toEqual(before);
    });

    it.each(['create', 'duplicate'] as const)(
      'backfills anchors for older choices on %s',
      async (action) => {
        const before = await shotIds();
        const [a, b] = before;
        const master = loadMaster(vaultRoot)!.data;
        saveMaster(vaultRoot, { ...master, excludedShots: [b] });
        createVersion(vaultRoot, { name: 'Older', id: 'older', hiddenShots: [a] });
        expect(loadMaster(vaultRoot)?.data.shotRefs).toBeUndefined();

        const reply =
          action === 'create'
            ? await service.createVersion({ name: 'New', hiddenShots: [a] })
            : await service.duplicateVersion('older', 'Copy');
        expect(reply.ok).toBe(true);

        changePhotos();
        expect(await shotIds()).toEqual(before);
      },
    );

    it('keeps a choice whose photo is gone and still saves', async () => {
      const loaded = await load();
      const gone = 'sh_0000000000000000';
      const version = await service.saveVersion({
        ...loaded.versions[0].data,
        hiddenShots: [gone],
      });
      const master = await service.saveMaster({ ...loaded.master.data, excludedShots: [gone] });
      expect(version.ok).toBe(true);
      expect(master.ok && master.data.data.excludedShots).toEqual([gone]);
    });

    it('still reports a conflict when the Master changed elsewhere', async () => {
      const loaded = await load();
      saveMaster(vaultRoot, {
        ...loaded.master.data,
        intro: { ...loaded.master.data.intro, heading: 'Changed elsewhere' },
      });
      const reply = await service.saveMaster(loaded.master.data, {
        expectedRevision: loaded.master.revision,
      });
      expect(!reply.ok && reply.code).toBe('CONFLICT');
    });
  });

  describe('descriptions', () => {
    function addText(folder: string, name: string, content: string): void {
      const file = makeFile(`t${texts.size}`, folder, {
        fileNameNfc: name,
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      texts.set(file.fileId, content);
      stacks.push(makeStack(file.fileId, folder, [file], null));
    }

    function addWork(invNo: string, folder: string): void {
      works.push(makeWork(invNo, folder));
      stacks.push(makeStack(`shot-${invNo}`, folder, [makeFile(`f-${invNo}`, folder)], invNo));
    }

    function addEvent(eventId: string, folder: string): void {
      events.push({ eventId, title: eventId, defaultFolderPath: folder } as unknown as EventSummary);
      works[0].events?.push({ eventId, title: eventId } as unknown as EventSummary);
    }

    it('uses only opis or description from the work and project folders', async () => {
      addWork('W-1', `${ROOT}/a`);
      addWork('W-2', `${ROOT}/b`);
      addEvent('show', `${ROOT}/show`);
      addText(`${ROOT}/a`, 'contract.txt', 'PRIVATE contract');
      addText(`${ROOT}/a`, 'Opis.MD', 'Public work text');
      addText(`${ROOT}/a/notes`, 'description.txt', 'PRIVATE nested');
      addText(`${ROOT}/b`, 'description-contract.txt', 'PRIVATE lookalike');
      addText(`${ROOT}/show`, 'agreement.md', 'PRIVATE agreement');
      addText(`${ROOT}/show`, 'DESCRIPTION.txt', 'Public project text');
      addText(`${ROOT}/show/texts`, 'opis.txt', 'PRIVATE nested');

      const { snapshot } = await load();
      expect(snapshot.works.map((w) => [w.id, w.description])).toEqual([
        ['W-1', 'Public work text'],
        ['W-2', null],
      ]);
      expect(snapshot.projects.map((p) => p.description)).toEqual(['Public project text']);
      expect(JSON.stringify(snapshot)).not.toContain('PRIVATE');
    });

    it('uses no text from a folder that several works or projects share', async () => {
      addWork('W-1', `${ROOT}/shared`);
      addWork('W-2', `${ROOT}/shared`);
      addEvent('one', `${ROOT}/show`);
      addEvent('two', `${ROOT}/show`);
      addText(`${ROOT}/shared`, 'opis.txt', 'PRIVATE shared');
      addText(`${ROOT}/show`, 'opis.txt', 'PRIVATE shared');

      const { snapshot } = await load();
      expect(snapshot.works).toHaveLength(2);
      expect(snapshot.projects).toHaveLength(2);
      expect(JSON.stringify(snapshot)).not.toContain('PRIVATE');
    });
  });
});
