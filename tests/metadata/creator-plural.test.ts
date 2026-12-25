import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * R-02 / D-106: AOCreator is an IPTC Bag and a work can have several creators. The reader must keep the
 * whole list (the mirror `creator` stays the first value), and a save must write the list back — never a
 * one-element array that erases co-author credit. Against the old code, the round-trip test fails twice:
 * the read collapsed to 'Anna Kowalska' and the write emitted a single-element Bag.
 */
describe('AOCreator plural: read, write and round-trip keep every creator', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  const multiCreatorRaw = {
    'XMP-iptcExt:ArtworkOrObject': [
      {
        AOTitle: 'Ciche Ogrody',
        AOSourceInvNo: '2026.001',
        AOCreator: ['Anna Kowalska', 'Ugo Nowak'],
      },
    ],
  } as Record<string, unknown>;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-creator-plural-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('reads the full creator Bag and mirrors only the first value', () => {
    const meta = parseDualLayerMetadata(multiCreatorRaw);
    expect(meta.artworks[0].creators).toEqual(['Anna Kowalska', 'Ugo Nowak']);
    expect(meta.artworks[0].creator).toBe('Anna Kowalska');
  });

  it('writes every creator from the entry, not just the mirror', () => {
    const meta = parseDualLayerMetadata(multiCreatorRaw);
    meta.documentId = 'xmp.did:test-document';
    const plan = buildDualLayerWritePlan(meta);
    const payload = JSON.stringify(plan.jsonPayload);
    expect(payload).toContain('Anna Kowalska');
    expect(payload).toContain('Ugo Nowak');
  });

  it('omits AOCreator entirely when the entry carries no creator', () => {
    const meta = parseDualLayerMetadata({
      'XMP-iptcExt:ArtworkOrObject': [{ AOTitle: 'Untitled Work' }],
    } as Record<string, unknown>);
    meta.documentId = 'xmp.did:test-document';
    const plan = buildDualLayerWritePlan(meta);
    expect(JSON.stringify(plan.jsonPayload)).not.toContain('AOCreator');
  });

  it('round-trips two creators through a real file: save, read back, both still there', async () => {
    const source = path.join(tmpRoot, 'co-authors.jpg');
    fs.writeFileSync(source, await makeJpegBuffer(140, 100));

    // Stamp a two-creator structure first.
    const meta = parseDualLayerMetadata(multiCreatorRaw);
    meta.documentId = 'xmp.did:test-document';
    const stampPlan = buildDualLayerWritePlan(meta);
    const stamped = path.join(tmpRoot, 'stamped.jpg');
    await engine.writeMetadataToStaging(source, stamped, stampPlan.args, stampPlan.jsonPayload, {
      strictWarnings: true,
    });

    // Read it back the way the app does, save it again unchanged, and count the creators.
    const raw = await engine.readRawTags(stamped);
    const reread = parseDualLayerMetadata(raw);
    expect(reread.artworks[0].creators).toEqual(['Anna Kowalska', 'Ugo Nowak']);

    const resavePlan = buildDualLayerWritePlan({ ...reread, documentId: 'xmp.did:test-document' });
    const resaved = path.join(tmpRoot, 'resaved.jpg');
    await engine.writeMetadataToStaging(
      stamped,
      resaved,
      resavePlan.args,
      resavePlan.jsonPayload,
      { strictWarnings: true },
    );
    const finalRaw = await engine.readRawTags(resaved);
    const finalMeta = parseDualLayerMetadata(finalRaw);
    expect(finalMeta.artworks[0].creators).toEqual(['Anna Kowalska', 'Ugo Nowak']);
    expect(finalMeta.artworks[0].creator).toBe('Anna Kowalska');
  });
});
