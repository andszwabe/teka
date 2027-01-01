import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  preclassifyImage,
  scoreCues,
  type PictureCues,
  type PreclassifyResult,
} from '../../src/core/ingest/preclassify';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';
import {
  blankWall,
  cataloguePage,
  darkRoom,
  diptychInRoom,
  exhibitionView,
  fullFrameArtwork,
  landscape,
  paintingOfARoom,
  sculptureOnFloor,
  singleArtwork,
} from '../fixtures/synthetic-scenes';

const NO_NAME = { artwork: false, view: false, eventFolder: false };

describe('pre-classifier: what one picture shows', () => {
  let dir: string;
  let counter = 0;

  beforeAll(() => {
    dir = createTempDir('teka-preclassify-');
  });
  afterAll(() => cleanupTempDir(dir));

  async function classify(
    image: Buffer,
    fileName = 'DSC01234.jpg',
    folderName = '',
  ): Promise<PreclassifyResult> {
    counter += 1;
    const fsPath = path.join(dir, `${counter}.jpg`);
    fs.writeFileSync(fsPath, image);
    return preclassifyImage({ fsPath, fileName, folderName });
  }

  it('sees an exhibition view: light wall, floor, several pictures', async () => {
    const result = await classify(await exhibitionView());
    expect(result.cues).toMatchObject({ floor: true, objects: 3, pictures: 3, galleryWall: true });
    expect(result.classification).toBe('view');
    expect(result.reason).toBe('a floor and several pictures on the wall');
  });

  it('sees one artwork with an even border', async () => {
    const result = await classify(await singleArtwork());
    expect(result.cues).toMatchObject({ floor: false, objects: 1, evenMargin: true });
    expect(result.classification).toBe('artwork');
    expect(result.reason).toBe('one work with an even border around it');
  });

  it('calls a full-frame work an artwork only when the name says so', async () => {
    const image = await fullFrameArtwork();
    expect((await classify(image)).classification).toBe('unclassified');
    const named = await classify(image, 'harbour_100x120cm.jpg');
    expect(named.classification).toBe('artwork');
    expect(named.reason).toBe('the name looks like an artwork name');
  });

  it.each([
    ['a blank wall', blankWall],
    ['a painting of a room', paintingOfARoom],
    ['a dark, low-contrast room', darkRoom],
    ['a sculpture on a floor', sculptureOnFloor],
    ['a landscape with a horizon', landscape],
    ['a diptych', diptychInRoom],
    ['a catalogue page', cataloguePage],
  ])('is not sure about %s', async (_name, draw) => {
    expect((await classify(await draw())).classification).toBe('unclassified');
  });

  it('is not sure when the name and the picture disagree', async () => {
    const view = await exhibitionView();
    expect((await classify(view, 'harbour_100x120cm.jpg')).classification).toBe('unclassified');
    const artwork = await singleArtwork();
    expect((await classify(artwork, 'quiet-room_install_01.jpg')).classification).toBe(
      'unclassified',
    );
  });

  it('needs a room in the picture before a view name counts', async () => {
    expect((await classify(await fullFrameArtwork(), 'open_space.jpg')).classification).toBe(
      'unclassified',
    );
    const named = await classify(await diptychInRoom(), 'quiet-room_install_01.jpg');
    expect(named.classification).toBe('view');
    expect(named.reason).toContain('the file name says so');
  });

  it('does not let an event folder alone make a view', async () => {
    const result = await classify(await singleArtwork(), 'DSC01234.jpg', '26_gallery_quiet-room');
    expect(result.classification).toBe('artwork');
    expect(
      (await classify(await blankWall(), 'DSC01234.jpg', '26_gallery_quiet-room')).classification,
    ).toBe('unclassified');
  });

  it('reads see-through, grey and 16-bit files', async () => {
    const source = await singleArtwork();
    const files = {
      'alpha.png': await sharp(source).ensureAlpha(0.99).png().toBuffer(),
      'grey.png': await sharp(source).greyscale().png().toBuffer(),
      'deep.tif': await sharp(source).toColourspace('rgb16').tiff({ compression: 'lzw' }).toBuffer(),
    };
    for (const [name, buffer] of Object.entries(files)) {
      const fsPath = path.join(dir, name);
      fs.writeFileSync(fsPath, buffer);
      const result = await preclassifyImage({ fsPath, fileName: name });
      expect(result.classification, name).toBe('artwork');
    }
  });

  it('gives no label, and no error, for a file it cannot open', async () => {
    const broken = await classify(Buffer.from('not a picture'), 'harbour_100x120cm.jpg');
    expect(broken).toEqual({
      classification: 'unclassified',
      reason: 'this picture could not be opened',
    });
    const missing = await preclassifyImage({
      fsPath: path.join(dir, 'missing.jpg'),
      fileName: 'missing.jpg',
    });
    expect(missing.classification).toBe('unclassified');
  });

  it('gives the same answer twice and leaves the file alone', async () => {
    const fsPath = path.join(dir, 'same.jpg');
    const image = await exhibitionView();
    fs.writeFileSync(fsPath, image);
    const input = { fsPath, fileName: 'same.jpg' };
    expect(await preclassifyImage(input)).toEqual(await preclassifyImage(input));
    expect(fs.readFileSync(fsPath).equals(image)).toBe(true);
  });

  it('never suggests a reject, whatever the cues', () => {
    const seen = new Set<string>();
    // Each bit of `bits` is one yes/no cue, so every combination is tried.
    for (let bits = 0; bits < 2 ** 7; bits += 1) {
      const on = (bit: number): boolean => ((bits >> bit) & 1) === 1;
      for (const objects of [0, 1, 2, 3]) {
        for (const fill of [0.1, 0.5]) {
          const cues: PictureCues = {
            wallArea: 0.5,
            galleryWall: on(0),
            floor: on(1),
            objects,
            pictures: objects,
            closePanels: on(2),
            largestFill: objects === 0 ? 0 : fill,
            evenMargin: on(3),
            roomLines: on(4),
          };
          const name = { ...NO_NAME, artwork: on(5), view: on(6) };
          seen.add(scoreCues(cues, name).classification);
        }
      }
    }
    expect([...seen].sort()).toEqual(['artwork', 'unclassified', 'view']);
  });
});
