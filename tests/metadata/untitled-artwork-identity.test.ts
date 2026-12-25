import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { DualLayerMetadata } from '../../src/shared/types';
import { buildDetailsMetadata, type DetailsFormState } from '../../src/shared/work-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const FORM: DetailsFormState = {
  assetType: 'artwork',
  title: 'Moules rouges',
  creators: ['Marcel Broodthaers'],
  year: '1965',
  heightStr: '80',
  widthStr: '100',
  depthStr: '',
  mediumParts: [{ role: 'material', text: 'enamel' }],
  artworkTypesList: ['painting'],
  shotVariant: 'crop',
  visibleWorks: [],
  eventTitle: '',
  openingDate: '',
  closingDate: '',
  eventKind: 'gallery',
  eventParticipants: [],
  participantsEdited: false,
  venue: '',
  city: '',
  country: '',
  countryCode: null,
  curator: '',
  photographer: '',
  credit: '',
  copyright: '',
  destinations: [],
  captionExtra: '',
};

describe('An untitled work keeps its inventory number', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-untitled-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('the reader keeps an entry with a number and no title, and drops one with neither', () => {
    const meta = parseDualLayerMetadata({
      'XMP-iptcExt:ArtworkOrObject': [
        { AOSourceInvNo: 'TK-65-0001', AOCreator: ['Marcel Broodthaers'] },
        { AOCreator: ['Marcel Broodthaers'] },
      ],
    });
    expect(meta.artworks).toHaveLength(1);
    expect(meta.artworks[0]).toMatchObject({
      invNo: 'TK-65-0001',
      title: '',
      creator: 'Marcel Broodthaers',
    });
  });

  it('clearing the title, saving again and rescanning never mints a new number', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const base = 'moules-rouges_80x100cm';
    const workDir = path.join(archiveDir, '1965', base);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, `${base}_web_crop.jpg`), await makeJpegBuffer(200, 160));

    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
        configBaseDirOverride: path.join(tmpRoot, 'config'),
      }),
      engine,
    );
    const save = async (patch: Partial<DetailsFormState>): Promise<DualLayerMetadata> => {
      // The base is what the Details panel holds: the indexed metadata of the selected stack.
      const stack = svc.listStacks()[0];
      const metadata = buildDetailsMetadata(
        { ...FORM, ...patch },
        { metadata: stack.metadata, dimensionsRawFallback: null },
      );
      const res = await svc.saveMetadataCommand({ items: [{ shotKey: stack.shotKey, metadata }] });
      if (!res.ok) throw new Error(res.message);
      const files = fs.readdirSync(workDir);
      expect(files).toHaveLength(1);
      return parseDualLayerMetadata(await engine.readRawTags(path.join(workDir, files[0])));
    };

    try {
      await svc.openArchive(archiveDir);
      const titled = await save({});
      const invNo = titled.artworks[0].invNo;
      expect(invNo).toMatch(/^TK-/);

      const untitled = await save({ title: '' });
      expect(untitled.artworks).toHaveLength(1);
      expect(untitled.artworks[0]).toMatchObject({
        invNo,
        title: '',
        creator: 'Marcel Broodthaers',
        year: '1965',
        heightCm: 80,
        widthCm: 100,
      });

      await svc.rescanArchive();
      expect(svc.listStacks()[0].metadata?.artworks[0]?.invNo).toBe(invNo);

      const savedAgain = await save({ title: '', year: '1966' });
      expect(savedAgain.artworks).toHaveLength(1);
      expect(savedAgain.artworks[0]).toMatchObject({ invNo, title: '', year: '1966' });

      // A variant change must resolve which files belong to the work, with no title to go by.
      const newVariant = await save({ title: '', year: '1966', shotVariant: 'wall' });
      expect(newVariant.artworks[0]).toMatchObject({ invNo, title: '' });
      expect(newVariant.shotVariant).toBe('wall');
      expect(fs.readdirSync(workDir)).toEqual([`${base}_web_wall.jpg`]);
      expect(svc.listArtworks().map((a) => a.artworkInvNo)).toEqual([invNo]);
    } finally {
      await svc.closeArchive();
    }
  });
});
