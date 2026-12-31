import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }));

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { composeDeck } from '../../src/core/portfolio/compose';
import { filterSnapshotExcludedWorks } from '../../src/core/portfolio/resolve';
import {
  createDefaultMaster,
  createDefaultVersion,
  parseMaster,
  serializeMaster,
} from '../../src/core/portfolio/schema';
import {
  loadMaster,
  loadPortfolio,
  portfolioMasterPath,
  saveMaster,
} from '../../src/core/portfolio/store';
import type {
  Deck,
  Master,
  Snapshot,
  SnapshotProject,
  SnapshotShot,
  SnapshotWork,
} from '../../src/core/portfolio/types';
import type { PortfolioElectronRenderer } from '../../src/electron/portfolio/pdf-export';
import { PortfolioService } from '../../src/electron/portfolio/service';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

/** A master.json as TEKA wrote it before works could be left out. */
const OLD_MASTER = {
  schema: 1,
  order: ['W-1', 'W-2'],
  excludedShots: ['sh_0000000000000001'],
  intro: { heading: 'Marcel Broodthaers', body: '', contact: '', futureIntro: 'keep' },
  settings: { background: '#111111', futureSetting: 7 },
  futureTop: { keep: true },
};

function shot(id: string): SnapshotShot {
  return {
    id,
    order: null,
    isCover: false,
    width: 1600,
    height: 1200,
    ratio: 1.333333,
    orientation: 'horizontal',
    variant: null,
    title: null,
    description: null,
    caption: null,
    imageKey: `img_${id}`,
  };
}

function work(id: string, shotIds: string[], projectIds: string[] = []): SnapshotWork {
  return {
    id,
    projectIds,
    title: `Title ${id}`,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: 'oil',
    dimensions: null,
    caption: `Caption ${id}`,
    description: `Text ${id}`,
    shots: shotIds.map(shot),
  };
}

function project(id: string, workIds: string[]): SnapshotProject {
  return {
    id,
    title: `Project ${id}`,
    year: '1968',
    openingDate: null,
    closingDate: null,
    venue: 'Example Gallery',
    city: null,
    country: null,
    description: `About ${id}`,
    workIds,
  };
}

function snapshotOf(works: SnapshotWork[], projects: SnapshotProject[] = []): Snapshot {
  return {
    schema: 1,
    artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
    works,
    projects,
  };
}

const deckShots = (deck: Deck): string[] =>
  deck.slides.flatMap((slide) => slide.images.map((image) => image.shotId));

describe('Master.excludedWorks in the saved file', () => {
  let vault: string;

  beforeEach(() => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-e1-store-'));
  });

  afterEach(() => {
    fs.rmSync(vault, { recursive: true, force: true });
  });

  const onDisk = (): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(portfolioMasterPath(vault), 'utf8')) as Record<string, unknown>;

  function writeOldMaster(): string {
    const file = portfolioMasterPath(vault);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = `${JSON.stringify(OLD_MASTER, null, 2)}\n`;
    fs.writeFileSync(file, text);
    return text;
  }

  it('starts new portfolios with an empty list', () => {
    expect(createDefaultMaster().excludedWorks).toEqual([]);
    expect(loadPortfolio(vault).master.data.excludedWorks).toEqual([]);
    expect(onDisk().excludedWorks).toEqual([]);
  });

  it('loads an old file unchanged and keeps the list absent across other saves', () => {
    const text = writeOldMaster();
    const loaded = loadPortfolio(vault).master;
    expect('excludedWorks' in loaded.data).toBe(false);
    expect(fs.readFileSync(portfolioMasterPath(vault), 'utf8')).toBe(text);

    saveMaster(vault, { ...loaded.data, order: ['W-2', 'W-1'] });
    expect(onDisk()).toEqual({ ...OLD_MASTER, order: ['W-2', 'W-1'] });
  });

  it('keeps an empty list distinct from an absent one, and unknown keys through both', () => {
    writeOldMaster();
    const old = loadMaster(vault)!.data;
    saveMaster(vault, { ...old, excludedWorks: ['W-2'] });
    expect(onDisk()).toEqual({ ...OLD_MASTER, excludedWorks: ['W-2'] });
    expect(loadMaster(vault)!.data.excludedWorks).toEqual(['W-2']);

    saveMaster(vault, { ...loadMaster(vault)!.data, excludedWorks: [] });
    expect(onDisk()).toEqual({ ...OLD_MASTER, excludedWorks: [] });
    expect(loadMaster(vault)!.data.excludedWorks).toEqual([]);
  });

  it('rejects a malformed list, and reads one from a newer schema', () => {
    for (const excludedWorks of ['W-1', null, [''], [7]]) {
      const parsed = parseMaster({ ...OLD_MASTER, excludedWorks });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.issues[0].path).toMatch(/^excludedWorks/);
    }
    const newer = parseMaster({ ...OLD_MASTER, schema: 2, excludedWorks: ['W-1'] });
    expect(newer.ok && newer.readOnly && newer.value.excludedWorks).toEqual(['W-1']);
  });

  it('does not write an undefined list', () => {
    const master: Master = { ...createDefaultMaster(), excludedWorks: undefined };
    expect('excludedWorks' in serializeMaster(master)).toBe(false);
  });
});

describe('composeDeck with works left out', () => {
  const version = createDefaultVersion();
  const full = snapshotOf(
    [
      work('W-1', ['sh_1a', 'sh_1b'], ['mixed']),
      work('W-2', ['sh_2a', 'sh_2b'], ['mixed', 'emptied']),
      work('W-3', ['sh_3a'], ['mixed', 'emptied']),
      work('W-4', ['sh_4a'], ['mixed']),
    ],
    [project('mixed', ['W-1', 'W-2', 'W-3', 'W-4']), project('emptied', ['W-2', 'W-3'])],
  );
  const master: Master = { ...createDefaultMaster(), excludedWorks: ['W-2', 'W-3'] };

  it('gives the same deck for an absent list, an empty one and unknown works', () => {
    const absent = createDefaultMaster();
    delete absent.excludedWorks;
    const deck = composeDeck({ snapshot: full, master: absent, version });
    for (const excludedWorks of [[], ['W-GONE']]) {
      expect(composeDeck({ snapshot: full, master: { ...absent, excludedWorks }, version })).toEqual(
        deck,
      );
    }
    expect(deckShots(deck)).toContain('sh_2a');
  });

  it('drops the works, their text and the projects they leave empty, without warnings', () => {
    const before = structuredClone(full);
    const deck = composeDeck({ snapshot: full, master, version });
    expect(deckShots(deck).sort()).toEqual(['sh_1a', 'sh_1b', 'sh_4a']);
    expect(JSON.stringify(deck)).not.toMatch(/W-2|W-3|emptied/);
    expect(deck.slides.filter((s) => s.kind === 'project-opener').map((s) => s.sourceId)).toEqual([
      'mixed',
    ]);
    expect(deck.warnings).toEqual([]);
    expect(full).toEqual(before);
  });

  it('keeps a left-out work out when a version chose or ordered it', () => {
    const deck = composeDeck({
      snapshot: full,
      master: { ...master, order: ['W-2', 'W-1'] },
      version: {
        ...version,
        selection: { mode: 'chosen', ids: ['W-2', 'W-4'] },
        order: ['W-2', 'W-4'],
      },
    });
    expect(deckShots(deck)).toEqual(['sh_4a']);
  });

  it.each(['master', 'version'] as const)('shows no intro photo from a left-out work (%s)', (level) => {
    const intro = { heading: 'Marcel Broodthaers', body: '', contact: '' };
    const deck = composeDeck({
      snapshot: full,
      master: { ...master, intro: level === 'master' ? { ...intro, shotId: 'sh_2a' } : intro },
      version: level === 'version' ? { ...version, intro: { shotId: 'sh_2a' } } : version,
    });
    expect(deck.slides[0].kind).toBe('intro');
    expect(deck.slides[0].images).toEqual([]);
    expect(deckShots(deck)).not.toContain('sh_2a');
    expect(deck.warnings).toHaveLength(1);
    expect(deck.warnings[0]).toMatchObject({
      kind: 'missing-intro-photo',
      message: 'The intro photo is hidden, so TEKA showed the intro without a photo.',
    });
  });

  it('removes left-out photos and text from pinned slides', () => {
    const deck = composeDeck({
      snapshot: full,
      master,
      version: {
        ...version,
        slides: {
          sl_mixed: { shots: ['sh_2a', 'sh_1a'], settings: {} },
          sl_gone: { shots: ['sh_2b', 'sh_3a'], settings: {} },
          sl_text: {
            shots: [],
            settings: { showDescription: true },
            anchor: { kind: 'work-text', sourceId: 'W-2', pageIndex: 0, leadShotId: null },
          },
        },
      },
    });
    expect(deck.slides.find((s) => s.id === 'sl_mixed')?.images.map((i) => i.shotId)).toEqual([
      'sh_1a',
    ]);
    expect(deck.slides.some((s) => s.id === 'sl_gone' || s.id === 'sl_text')).toBe(false);
    expect(deckShots(deck).sort()).toEqual(['sh_1a', 'sh_1b', 'sh_4a']);
    expect(JSON.stringify(deck.slides)).not.toContain('W-2');
  });

  it('keeps a photo shared with an included work, shown as that work', () => {
    const shared = snapshotOf([work('W-1', ['sh_s']), work('W-2', ['sh_s', 'sh_2'])]);
    const deck = composeDeck({
      snapshot: shared,
      master: { ...createDefaultMaster(), excludedWorks: ['W-2'] },
      version,
    });
    expect(deck.slides.flatMap((s) => s.images).map((i) => [i.shotId, i.workId])).toEqual([
      ['sh_s', 'W-1'],
    ]);
  });

  it('returns the snapshot itself when nothing is left out', () => {
    expect(filterSnapshotExcludedWorks(full, undefined)).toBe(full);
    expect(filterSnapshotExcludedWorks(full, [])).toBe(full);
  });
});

describe('PortfolioService with works left out', () => {
  let tmp: string;
  let vaultRoot: string;
  let works: ArtworkSummary[];
  let stacks: ImageStack[];
  let printedHtml: string[];
  let service: PortfolioService;

  function addPhoto(invNo: string, name: string, destinations: string[] = []): void {
    const folder = path.join(vaultRoot, invNo);
    const file = {
      fileId: name,
      shotKey: name,
      rawFsPath: path.join(folder, `${name}.jpg`),
      canonicalNfcPath: path.join(folder, `${name}.jpg`),
      relativeNfcPath: `${invNo}/${name}.jpg`,
      parentDirNfc: folder,
      logicalParentDirNfc: folder,
      fileNameNfc: `${name}.jpg`,
      extension: '.jpg',
      assetRole: 'work_stack',
      imageRole: 'web',
      mediaFamily: 'raster',
      pixelWidth: 1600,
      pixelHeight: 1200,
      stSize: 1000,
      stMtimeMs: 1,
      isDataless: false,
      imageDataHash: `hash-${name}`,
      pdq: null,
      headTailHash: null,
      xmpDocId: `xmp.did:${name}`,
      stackOrder: null,
      metadataJson: null,
    } as unknown as FileRecord;
    stacks.push({
      shotKey: name,
      baseName: name,
      logicalParentDirNfc: folder,
      assetRole: 'work_stack',
      files: [file],
      previewFile: file,
      parsed: { year: null, title: name, dimensionsRaw: null, shotVariant: null, venue: null },
      metadata: {
        assetType: 'artwork',
        artworks: [{ invNo }],
        destinations,
      } as unknown as DualLayerMetadata,
      stackOrder: null,
    } as unknown as ImageStack);
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-e1-service-'));
    vaultRoot = path.join(tmp, 'vault');
    fs.mkdirSync(vaultRoot);
    stacks = [];
    printedHtml = [];
    works = ['W-1', 'W-2'].map(
      (artworkInvNo) =>
        ({
          artworkInvNo,
          title: `Title ${artworkInvNo}`,
          creator: 'Marcel Broodthaers',
          year: '1968',
          medium: 'oil',
          media: ['oil'],
          stackCount: 1,
          folderPathNfc: path.join(vaultRoot, artworkInvNo),
          thumbnailFile: null,
          events: [],
        }) as unknown as ArtworkSummary,
    );
    // Neither work carries the Portfolio mark; one photo of W-1 does.
    addPhoto('W-1', 'one-a', ['portfolio']);
    addPhoto('W-1', 'one-b');
    addPhoto('W-2', 'two-a');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmp, 'cache'),
      configBaseDirOverride: path.join(tmp, 'data'),
    });
    const renderer: PortfolioElectronRenderer = {
      measureOverflow: async (html) => {
        printedHtml.push(html);
        return [];
      },
      renderPdf: async (html: string) => {
        printedHtml.push(html);
        return Buffer.from('%PDF-1.4\n%%EOF\n', 'ascii');
      },
      getBlockedRequests: () => [],
      dispose: async () => undefined,
    };
    service = new PortfolioService(
      {
        getOpenVaultRoot: () => vaultRoot,
        getPlatform: () => platform,
        assertVaultWritable: async () => undefined,
        getExifTool: () => undefined,
        listArtworks: () => works,
        listEvents: () => [],
        listStacks: () => stacks,
        getArtistProfile: () => ({ artistName: 'Marcel Broodthaers' }),
        getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
        readTextSnippet: async () => null,
      } as unknown as ArchiveService,
      { rendererFactory: () => renderer },
    );
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function load() {
    const reply = await service.load();
    if (!reply.ok) throw new Error(reply.message);
    return reply.data;
  }

  async function previewShots(): Promise<{ html: string; perWork: Record<string, number> }> {
    const reply = await service.preview({ versionId: 'full-portfolio' });
    if (!reply.ok) throw new Error(reply.message);
    const perWork: Record<string, number> = {};
    for (const image of reply.data.deck.slides.flatMap((s) => s.images)) {
      perWork[image.workId!] = (perWork[image.workId!] ?? 0) + 1;
    }
    return { html: reply.data.html, perWork };
  }

  async function leaveOut(excludedWorks: string[]): Promise<void> {
    const { master } = await load();
    const saved = await service.saveMaster(
      { ...master.data, excludedWorks },
      { expectedRevision: master.revision },
    );
    if (!saved.ok) throw new Error(saved.message);
  }

  it('shows works without the Portfolio mark', async () => {
    expect((await load()).snapshot.works.map((w) => w.id)).toEqual(['W-1', 'W-2']);
    expect((await previewShots()).perWork).toEqual({ 'W-1': 2, 'W-2': 1 });
  });

  it('leaves a work out of the preview and the PDF, later photos too, until it is put back', async () => {
    await leaveOut(['W-1']);
    addPhoto('W-1', 'one-new', ['portfolio']);

    const { html, perWork } = await previewShots();
    expect(perWork).toEqual({ 'W-2': 1 });
    expect(html).not.toContain('Title W-1');

    const exported = await service.exportPdf({ versionId: 'full-portfolio' });
    expect(exported.ok).toBe(true);
    expect(printedHtml.length).toBeGreaterThan(0);
    for (const page of printedHtml) {
      expect(page).toContain('Title W-2');
      expect(page).not.toContain('Title W-1');
    }

    // Still listed, with the new photo, so it can be put back.
    const listed = (await load()).snapshot.works.find((w) => w.id === 'W-1');
    expect(listed?.shots).toHaveLength(3);

    await leaveOut([]);
    expect((await previewShots()).perWork).toEqual({ 'W-1': 3, 'W-2': 1 });
  });

  it('still knows a left-out or hidden photo after it becomes cloud-only', async () => {
    const before = await load();
    const [first] = before.snapshot.works[0].shots;
    const saved = await service.saveMaster(
      { ...before.master.data, excludedShots: [first.id] },
      { expectedRevision: before.master.revision },
    );
    expect(saved.ok).toBe(true);
    for (const stack of stacks) {
      if (stack.shotKey.startsWith('one-')) stack.files[0].isDataless = true;
    }

    const after = await load();
    expect(after.snapshot.works.flatMap((w) => w.shots.map((s) => s.id))).not.toContain(first.id);
    expect(after.knownShotIds).toContain(first.id);
    expect(after.knownShotsIncomplete).toBe(false);
    expect(after.master.data.excludedShots).toEqual([first.id]);
  });

  it('reports incomplete knowledge only when a cloud-only photo cannot be identified', async () => {
    const file = stacks[0].files[0];
    file.imageDataHash = null;
    expect((await load()).knownShotsIncomplete).toBe(false);

    file.isDataless = true;
    expect((await load()).knownShotsIncomplete).toBe(true);

    file.xmpDocId = null;
    file.imageDataHash = 'hash-one-a';
    expect((await load()).knownShotsIncomplete).toBe(false);

    file.imageDataHash = null;
    expect((await load()).knownShotsIncomplete).toBe(true);
  });

  it('does not add the list to an old file when only photo anchors are saved', async () => {
    const file = portfolioMasterPath(vaultRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...OLD_MASTER, excludedShots: [] }));
    const loaded = await load();
    const hidden = loaded.snapshot.works[0].shots[0].id;
    const saved = await service.saveVersion({ ...loaded.versions[0].data, hiddenShots: [hidden] });
    expect(saved.ok).toBe(true);
    const master = loadMaster(vaultRoot)!.data;
    expect(Object.keys(master.shotRefs ?? {})).toEqual([hidden]);
    expect('excludedWorks' in master).toBe(false);
  });
});
