import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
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

    it('keeps hidden and excluded photos with no document/lineage IDs hidden after pixel edits and moves', async () => {
      const mediaDir = path.join(tmp, 'media');
      const movedDir = path.join(tmp, 'moved');
      fs.mkdirSync(mediaDir, { recursive: true });
      fs.mkdirSync(movedDir, { recursive: true });

      const writePatternJpeg = async (filePath: string, seed: number): Promise<void> => {
        const w = 256;
        const h = 256;
        const cells = 8;
        const cw = w / cells;
        const ch = h / cells;
        let s = seed;
        const rand = (): number => {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          return s / 0xffffffff;
        };
        const grid: number[] = [];
        for (let i = 0; i < cells * cells * 3; i += 1) {
          grid.push(30 + Math.floor(rand() * 190));
        }
        const raw = Buffer.alloc(w * h * 3);
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const gx = Math.min(cells - 1, Math.floor(x / cw));
            const gy = Math.min(cells - 1, Math.floor(y / ch));
            const g = (gy * cells + gx) * 3;
            const idx = (y * w + x) * 3;
            raw[idx] = grid[g];
            raw[idx + 1] = grid[g + 1];
            raw[idx + 2] = grid[g + 2];
          }
        }
        await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
          .jpeg({ quality: 95 })
          .toFile(filePath);
      };

      const hiddenPath = path.join(mediaDir, 'hidden_web.jpg');
      const excludedPath = path.join(mediaDir, 'excluded_web.jpg');
      const visiblePath = path.join(mediaDir, 'visible_web.jpg');
      await writePatternJpeg(hiddenPath, 11);
      await writePatternJpeg(excludedPath, 2222);
      await writePatternJpeg(visiblePath, 333333);

      const statFile = (id: string, fsPath: string, hash: string): FileRecord => {
        const st = fs.statSync(fsPath);
        return makeFile(id, path.dirname(fsPath), {
          fileNameNfc: path.basename(fsPath),
          rawFsPath: fsPath,
          canonicalNfcPath: fsPath,
          relativeNfcPath: path.basename(fsPath),
          pixelWidth: 256,
          pixelHeight: 256,
          stSize: st.size,
          stMtimeMs: st.mtimeMs,
          imageDataHash: hash,
          pdq: null,
          xmpDocId: null,
        });
      };

      const hiddenFile = statFile('no-id-hidden', hiddenPath, 'hash-no-id-hidden-v1');
      const excludedFile = statFile('no-id-excluded', excludedPath, 'hash-no-id-excluded-v1');
      const visibleFile = statFile('no-id-visible', visiblePath, 'hash-no-id-visible-v1');

      works = [makeWork('W-1', mediaDir)];
      stacks = [
        makeStack('sk-hidden', mediaDir, [hiddenFile], 'W-1'),
        makeStack('sk-excluded', mediaDir, [excludedFile], 'W-1'),
        makeStack('sk-visible', mediaDir, [visibleFile], 'W-1'),
      ];

      const loaded = await load();
      const idsBefore = loaded.snapshot.works[0].shots.map((s) => s.id);
      expect(idsBefore).toHaveLength(3);

      // Map exact ShotIds from current snapshot by matching single-stack calls.
      const idFor = async (st: ImageStack): Promise<string> => {
        const savedStacks = stacks;
        stacks = [st];
        try {
          return (await load()).snapshot.works[0].shots[0].id;
        } finally {
          stacks = savedStacks;
        }
      };
      const exactHiddenId = await idFor(stacks[0]);
      const exactExcludedId = await idFor(stacks[1]);
      const exactVisibleId = await idFor(stacks[2]);
      expect(new Set([exactHiddenId, exactExcludedId, exactVisibleId]).size).toBe(3);

      const savedVer = await service.saveVersion(
        { ...loaded.versions[0].data, hiddenShots: [exactHiddenId] },
        { expectedRevision: loaded.versions[0].revision },
      );
      expect(savedVer.ok).toBe(true);
      const savedMaster = await service.saveMaster(
        { ...loaded.master.data, excludedShots: [exactExcludedId] },
        { expectedRevision: loaded.master.revision },
      );
      expect(savedMaster.ok).toBe(true);

      const refs = loadMaster(vaultRoot)?.data.shotRefs ?? {};
      expect(refs[exactHiddenId]?.pdqHashes).toHaveLength(1);
      expect(refs[exactExcludedId]?.pdqHashes).toHaveLength(1);
      expect(JSON.stringify(refs)).not.toContain(tmp);

      // Edit pixels and move/rename both hidden and excluded files; keep IDs and pdq null.
      const hiddenEditedPath = path.join(movedDir, 'renamed_hidden_edit.jpg');
      const excludedEditedPath = path.join(movedDir, 'renamed_excluded_edit.jpg');
      await sharp(hiddenPath)
        .modulate({ brightness: 1.08, saturation: 1.15 })
        .jpeg({ quality: 82 })
        .toFile(hiddenEditedPath);
      await sharp(excludedPath)
        .modulate({ brightness: 0.94, saturation: 1.12 })
        .jpeg({ quality: 80 })
        .toFile(excludedEditedPath);

      stacks = [
        makeStack(
          'sk-hidden-moved',
          movedDir,
          [statFile('no-id-hidden-2', hiddenEditedPath, 'hash-no-id-hidden-v2')],
          'W-1',
        ),
        makeStack(
          'sk-excluded-moved',
          movedDir,
          [statFile('no-id-excluded-2', excludedEditedPath, 'hash-no-id-excluded-v2')],
          'W-1',
        ),
        makeStack('sk-visible', mediaDir, [visibleFile], 'W-1'),
      ];

      const after = await load();
      const afterIds = after.snapshot.works[0].shots.map((s) => s.id).sort();
      expect(afterIds).toEqual([exactHiddenId, exactExcludedId, exactVisibleId].sort());

      const preview = await service.preview({ versionId: after.versions[0].data.id });
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      const slideShotIds = preview.data.deck.slides.flatMap((sl) =>
        sl.images.map((img) => img.shotId),
      );
      expect(slideShotIds).toEqual([exactVisibleId]);
      expect(preview.data.html).not.toContain(exactHiddenId);
      expect(preview.data.html).not.toContain(exactExcludedId);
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
