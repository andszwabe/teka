import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PersistentExifToolEngine, type RawTagRecord } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import type { DualLayerMetadata } from '../../src/shared/types';
import { buildDetailsMetadata, type DetailsFormState } from '../../src/shared/work-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const FULL_FORM: DetailsFormState = {
  assetType: 'artwork',
  title: 'Moules rouges',
  creators: ['Marcel Broodthaers'],
  year: '1965',
  heightStr: '81',
  widthStr: '107',
  depthStr: '7',
  mediumParts: [{ role: 'material', text: 'enamel' }],
  artworkTypesList: ['painting'],
  shotVariant: 'crop',
  imageVariant: 'alternate',
  shotNote: 'raking light',
  visibleWorks: [],
  eventTitle: 'Sample Exhibition',
  openingDate: '2024-03-01',
  closingDate: '2024-05-02',
  eventKind: 'gallery',
  eventParticipants: [{ name: 'Sample Participant', isSelf: false }],
  participantsEdited: false,
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  countryCode: 'BE',
  curator: 'Sample Curator',
  photographer: 'Sample Photographer',
  credit: 'Sample Credit',
  copyright: 'Sample Rights',
  destinations: ['website'],
  captionExtra: 'Sample Caption Note',
};

interface ClearCase {
  field: string;
  patch: Partial<DetailsFormState>;
  /** Tags that must exist before the clear and be absent after it. */
  tags?: string[];
  /** A value that must not remain anywhere in XMP or IPTC, including inside structs. */
  text?: string;
}

const CLEAR_CASES: ClearCase[] = [
  {
    field: 'title',
    patch: { title: '' },
    tags: ['XMP-dc:Title', 'IPTC:ObjectName', 'XMP-photoshop:Headline', 'IPTC:Headline'],
    text: 'Moules rouges',
  },
  { field: 'creators', patch: { creators: [] }, text: 'Marcel Broodthaers' },
  { field: 'year', patch: { year: '' }, text: '1965' },
  { field: 'dimensions', patch: { heightStr: '', widthStr: '', depthStr: '' }, text: '81 × 107' },
  { field: 'medium', patch: { mediumParts: [] }, tags: ['XMP-teka:MediumParts'], text: 'enamel' },
  { field: 'artwork types', patch: { artworkTypesList: [] }, tags: ['XMP-teka:WorkTypes'] },
  { field: 'shot variant', patch: { shotVariant: '' }, tags: ['XMP-teka:ShotVariant'] },
  { field: 'image variant', patch: { imageVariant: '' }, tags: ['XMP-teka:ImageVariant'] },
  { field: 'shot note', patch: { shotNote: '' }, tags: ['XMP-teka:ShotNote'] },
  {
    field: 'event title',
    patch: { eventTitle: '' },
    tags: ['XMP-iptcExt:Event'],
    text: 'Sample Exhibition',
  },
  { field: 'opening date', patch: { openingDate: '' }, tags: ['XMP-teka:EventOpen'] },
  { field: 'closing date', patch: { closingDate: '' }, tags: ['XMP-teka:EventClose'] },
  { field: 'participants', patch: { eventParticipants: [] }, text: 'Sample Participant' },
  { field: 'venue', patch: { venue: '' }, tags: ['IPTC:Sub-location'], text: 'Example Gallery' },
  { field: 'city', patch: { city: '' }, tags: ['IPTC:City'], text: 'Brussels' },
  {
    field: 'country',
    patch: { country: '', countryCode: null },
    tags: ['IPTC:Country-PrimaryLocationName', 'IPTC:Country-PrimaryLocationCode'],
    text: 'Belgium',
  },
  { field: 'curator', patch: { curator: '' }, text: 'Sample Curator' },
  {
    field: 'photographer',
    patch: { photographer: '' },
    tags: ['XMP-dc:Creator', 'IPTC:By-line'],
    text: 'Sample Photographer',
  },
  {
    field: 'credit',
    patch: { credit: '' },
    tags: ['XMP-photoshop:Credit', 'IPTC:Credit'],
    text: 'Sample Credit',
  },
  {
    field: 'copyright',
    patch: { copyright: '' },
    tags: ['XMP-dc:Rights', 'IPTC:CopyrightNotice'],
    text: 'Sample Rights',
  },
  { field: 'destinations', patch: { destinations: [] }, tags: ['XMP-teka:Destinations'] },
  {
    field: 'extra caption',
    patch: { captionExtra: '' },
    tags: ['XMP-photoshop:Instructions'],
    text: 'Sample Caption Note',
  },
];

/** The embedded values as text, without the random document/instance ids. */
function embeddedText(raw: RawTagRecord): string {
  return JSON.stringify(
    Object.entries(raw).filter(([k]) => /^(XMP|IPTC)/.test(k) && !k.startsWith('XMP-xmpMM:')),
  );
}

describe('Emptying a field in the Details form removes it from the file', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let filled: string;
  let filledRaw: RawTagRecord;
  let base: DualLayerMetadata;
  let counter = 0;

  async function write(source: string, meta: DualLayerMetadata): Promise<string> {
    const target = path.join(tmpRoot, `out-${(counter += 1)}.jpg`);
    const plan = buildDualLayerWritePlan(meta, { existingRawTags: await engine.readRawTags(source) });
    await engine.writeMetadataToStaging(source, target, plan.args, plan.jsonPayload, {
      strictWarnings: true,
    });
    return target;
  }

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-clear-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    const blank = path.join(tmpRoot, 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(120, 90));
    filled = await write(
      blank,
      buildDetailsMetadata(FULL_FORM, { metadata: null, dimensionsRawFallback: null }),
    );
    filledRaw = await engine.readRawTags(filled);
    base = parseDualLayerMetadata(filledRaw);
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it.each(CLEAR_CASES)('$field', async ({ patch, tags = [], text }) => {
    for (const tag of tags) expect(filledRaw[tag], tag).toBeDefined();
    if (text) expect(embeddedText(filledRaw)).toContain(text);

    const meta = buildDetailsMetadata(
      { ...FULL_FORM, ...patch },
      { metadata: base, dimensionsRawFallback: null },
    );
    const raw = await engine.readRawTags(await write(filled, meta));

    for (const tag of tags) expect(raw[tag], tag).toBeUndefined();
    if (text) expect(embeddedText(raw)).not.toContain(text);

    // Nothing else is cleared along with it.
    for (const other of CLEAR_CASES) {
      for (const tag of other.tags ?? []) {
        if (!tags.includes(tag)) expect(raw[tag], tag).toEqual(filledRaw[tag]);
      }
    }
  });

  it('clearing the title removes the second title but keeps a foreign language member', async () => {
    const seeded = path.join(tmpRoot, 'languages.jpg');
    await engine.writeMetadataToStaging(filled, seeded, [
      '-XMP-dc:Title-de=Rote Muscheln',
      '-XMP-dc:Title-fr=Moules rouges',
    ]);
    const disk = parseDualLayerMetadata(await engine.readRawTags(seeded), { secondLanguage: 'fr' });
    expect(disk.artworks[0].titleSecondary).toBe('Moules rouges');

    const meta = buildDetailsMetadata(
      { ...FULL_FORM, title: '' },
      { metadata: disk, dimensionsRawFallback: null },
    );
    const raw = await engine.readRawTags(await write(seeded, meta));
    expect(raw['XMP-dc:Title']).toBeUndefined();
    expect(raw['XMP-dc:Title-fr']).toBeUndefined();
    expect(raw['XMP-dc:Title-de']).toBe('Rote Muscheln');
  });
});
