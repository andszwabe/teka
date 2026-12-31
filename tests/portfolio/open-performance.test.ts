import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }));

import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { PortfolioService } from '../../src/electron/portfolio/service';

const WORKS = 500;
const PHOTOS_PER_WORK = 4;
const RUNS = 3;
const TARGET_MS = 3_000;

/** A small JPEG with the work's record embedded and a unique tail, so every photo is distinct. */
function photo(base: Buffer, invNo: string, title: string, index: number): Buffer {
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmpMM:DocumentID="xmp.did:open-${index}"><Iptc4xmpExt:ArtworkOrObject><rdf:Bag><rdf:li rdf:parseType="Resource"><Iptc4xmpExt:AOSourceInvNo>${invNo}</Iptc4xmpExt:AOSourceInvNo><Iptc4xmpExt:AOTitle><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></Iptc4xmpExt:AOTitle><Iptc4xmpExt:AOCreator><rdf:Seq><rdf:li>Marcel Broodthaers</rdf:li></rdf:Seq></Iptc4xmpExt:AOCreator></rdf:li></rdf:Bag></Iptc4xmpExt:ArtworkOrObject></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const body = Buffer.from(`http://ns.adobe.com/xap/1.0/\0${xmp}`, 'utf8');
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  const tail = Buffer.from(`\nTEKA${String(index).padStart(7, '0')}`, 'ascii');
  return Buffer.concat([base.subarray(0, 2), head, body, base.subarray(2), tail]);
}

describe('opening Portfolio on a large vault', () => {
  let tmp: string;
  let engine: PersistentExifToolEngine;
  let archive: ArchiveService;
  let service: PortfolioService;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-e1-open-'));
    const vault = path.join(tmp, 'vault');
    const base = await sharp({
      create: { width: 160, height: 120, channels: 3, background: { r: 120, g: 90, b: 70 } },
    })
      .jpeg()
      .toBuffer();
    for (let w = 1; w <= WORKS; w += 1) {
      const number = String(w).padStart(4, '0');
      const name = `24_work-${number}_40x30cm`;
      const folder = path.join(vault, '2024', name);
      fs.mkdirSync(folder, { recursive: true });
      for (let p = 1; p <= PHOTOS_PER_WORK; p += 1) {
        fs.writeFileSync(
          path.join(folder, `${name}_0${p}_web.jpg`),
          photo(base, `TEKA-2024-${number}`, `Work ${number}`, w * 10 + p),
        );
      }
      fs.writeFileSync(path.join(folder, 'opis.txt'), `Text about work ${number}.`);
    }

    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    archive = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmp, 'cache'),
        configBaseDirOverride: path.join(tmp, 'config'),
      }),
      engine,
    );
    await archive.openArchive(vault);
    service = new PortfolioService(archive);
  }, 240_000);

  afterAll(async () => {
    await archive?.close();
    await engine?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** What the window asks for when Portfolio opens: everything, then the default order's slides. */
  async function open(): Promise<{ loadMs: number; previewMs: number }> {
    const start = performance.now();
    const loaded = await service.load();
    const loadMs = performance.now() - start;
    if (!loaded.ok) throw new Error(loaded.message);
    const { snapshot, master, versions } = loaded.data;
    expect(snapshot.works).toHaveLength(WORKS);
    expect(snapshot.works.every((w) => w.shots.length === PHOTOS_PER_WORK)).toBe(true);

    const previewStart = performance.now();
    const preview = await service.preview({
      masterOverride: { ...master.data, order: [], excludedShots: [], excludedWorks: [] },
      versionOverride: versions[0].data,
      runFitCheck: false,
    });
    const previewMs = performance.now() - previewStart;
    if (!preview.ok) throw new Error(preview.message);
    const shown = preview.data.deck.slides.flatMap((s) => s.images);
    expect(shown).toHaveLength(WORKS * PHOTOS_PER_WORK);
    return { loadMs, previewMs };
  }

  it('opens 500 works with 2,000 photos in under 3 seconds once warm', async () => {
    const show = (t: { loadMs: number; previewMs: number }) =>
      `load ${t.loadMs.toFixed(0)} ms + default order ${t.previewMs.toFixed(0)} ms`;
    const cold = await open();
    const warm: Array<{ loadMs: number; previewMs: number }> = [];
    for (let i = 0; i < RUNS; i += 1) warm.push(await open());
    console.info(`Portfolio open, cold: ${show(cold)}`);
    for (const run of warm) console.info(`Portfolio open, warm: ${show(run)}`);

    // The fastest run, so a busy machine does not fail the test.
    expect(Math.min(...warm.map((t) => t.loadMs + t.previewMs))).toBeLessThan(TARGET_MS);
  }, 240_000);
});
