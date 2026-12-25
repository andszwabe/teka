import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
} from '../../src/shared/ingest-draft';
import type { BatchIngestDefaults, IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * N-8 guard. `sanitizeSlugAscii` belongs to filenames. What the artist types is data and must
 * reach the archive byte for byte (NFC), or every Polish title loses its diacritics on the way in.
 */
describe('free text is never slugified on its way to the draft', () => {
  let tmpRoot: string;
  let deliveryDir: string;
  let archiveDir: string;
  let cards: IngestCard[];
  let defaults: BatchIngestDefaults;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-n8-');
    deliveryDir = path.join(tmpRoot, 'delivery');
    archiveDir = path.join(tmpRoot, 'archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(deliveryDir, 'obraz.jpg'), await makeJpegBuffer(1200, 900));
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });
    cards = await scanIncomingFolder(deliveryDir, platform);
    defaults = {
      ...createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro-Świątek' }),
      year: '2026',
    };
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('keeps the typed title and creator verbatim while the folder name is slugged', async () => {
    const title = 'Żółć i biel — 40%';
    const creator = 'Katarzyna Kobro-Świątek';
    const draft = {
      ...createInitialCardDraft(defaults),
      classification: 'artwork' as const,
      workTitle: title,
      heightStr: '40',
      widthStr: '30',
    };

    const decisions = buildIngestItemDecisions(
      cards,
      { [cards[0].cardId]: draft },
      [],
      { ...defaults, artistName: creator },
    );
    expect(decisions[0].artwork?.title).toBe(title);
    expect(decisions[0].artwork?.creator).toBe(creator);

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: { ...defaults, artistName: creator },
        items: decisions,
      },
      cards,
    );
    const rel = plan.operations[0].relativeTargetNfc;
    // The path is ASCII and lowercase; the data above is not.
    expect(rel).toMatch(/zolc-i-biel-40_40x30cm/);
    expect(rel).not.toMatch(/Żółć/);
  });

  it('keeps `other visible text` unmodified', () => {
    const draft = {
      ...createInitialCardDraft(defaults),
      classification: 'view' as const,
      otherVisibleText: 'Żółta plama, Krzesło po lewej',
    };
    const decisions = buildIngestItemDecisions(cards, { [cards[0].cardId]: draft }, [], defaults);
    const titles = decisions[0].visibleArtworks?.map((a) => a.title) ?? [];
    expect(titles).toEqual(['Żółta plama', 'Krzesło po lewej']);
  });

  it('no shared module reaches for the filename slugger', () => {
    const sharedDir = path.resolve(__dirname, '../../src/shared');
    const offenders = fs
      .readdirSync(sharedDir)
      .filter((name) => name.endsWith('.ts'))
      .filter((name) => fs.readFileSync(path.join(sharedDir, name), 'utf8').includes('sanitizeSlugAscii'));
    expect(offenders).toEqual([]);
  });
});
