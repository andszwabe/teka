import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reviewViews, readViewLabels } from '../../scripts/dataset/review';
import { imageOf, topUp, TOPUP_TYPES } from '../../scripts/dataset/topup';

// Every picture here is drawn by the test; the museum's service is imitated, never called.

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-review-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const drawn = (shade: number): Promise<Buffer> =>
  sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: shade, g: 90, b: 90 } },
  })
    .jpeg()
    .toBuffer();

const record = (id: number, type: string, over: Record<string, unknown> = {}) => ({
  id,
  type,
  accession_number: `X.${id}`,
  share_license_status: 'CC0',
  title: 'Drawn',
  creditline: 'Example Gallery',
  url: `https://www.clevelandart.org/art/X.${id}`,
  images: { web: { url: `https://openaccess-cdn.clevelandart.org/${id}/web.jpg` } },
  ...over,
});

describe('top-up', () => {
  it('takes a picture only from a CC0 record on the museum’s own address', () => {
    expect(imageOf(record(1, 'Print'))).toContain('/1/web.jpg');
    expect(imageOf(record(1, 'Print', { share_license_status: 'Copyrighted' }))).toBeNull();
    expect(imageOf(record(1, 'Print', { copyright: 'Somebody' }))).toBeNull();
    const elsewhere = { web: { url: 'https://example.com/a.jpg' } };
    expect(imageOf(record(1, 'Print', { images: elsewhere }))).toBeNull();
  });

  it('adds each type’s share once, leaving out duplicates', async () => {
    const originals = path.join(root, 'originals');
    const manifest = path.join(root, 'manifest.jsonl');
    fs.writeFileSync(manifest, JSON.stringify({ file: 'old.jpg', accession_number: 'X.100' }));
    const fake = (async (input: string) => {
      const url = new URL(input);
      if (url.hostname !== 'openaccess-api.clevelandart.org') {
        return new Response(new Uint8Array(await drawn(Number(url.pathname.split('/')[1]) % 250)));
      }
      const type = url.searchParams.get('type') as (typeof TOPUP_TYPES)[number];
      const first = (TOPUP_TYPES.indexOf(type) + 1) * 100;
      return Response.json({ data: [0, 1, 2, 3].map((at) => record(first + at * 7, type)) });
    }) as typeof fetch;
    const options = { originals, manifest, perType: 2, pauseMs: 0, fetch: fake };

    const first = await topUp(options);
    expect(Object.values(first.added)).toEqual([2, 2, 2, 2, 2]);
    expect(fs.existsSync(path.join(originals, 'cma-100.jpg'))).toBe(false);
    const lines = fs.readFileSync(manifest, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(11);
    expect(JSON.parse(lines[1])).toMatchObject({ license: 'CC0', artwork_type: 'Print' });

    const again = await topUp(options);
    expect(Object.values(again.added)).toEqual([0, 0, 0, 0, 0]);
  });

  it('will not write inside the repository', async () => {
    await expect(
      topUp({ originals: path.resolve('artifacts/o'), manifest: path.join(root, 'm.jsonl') }),
    ).rejects.toThrow('outside the repository');
  });
});

describe('review of real views', () => {
  it('drafts labels and sheets, and keeps what a person corrected', async () => {
    const views = path.join(root, 'views');
    fs.mkdirSync(views);
    const free = { license: 'CC0', artist_death_year: 1900, recognisable_visitors: false };
    const lines: string[] = [];
    for (let at = 0; at < 10; at += 1) {
      fs.writeFileSync(path.join(views, `v${at}.jpg`), await drawn(at * 20));
      const show = at < 4 ? { show_id: 'one' } : {};
      lines.push(JSON.stringify({ file: `v${at}.jpg`, title: 'A <room>', ...free, ...show }));
    }
    fs.writeFileSync(path.join(root, 'views.jsonl'), lines.join('\n'));
    const options = {
      views,
      viewsManifest: path.join(root, 'views.jsonl'),
      viewLabels: path.join(root, 'views-labels.json'),
      sheets: path.join(root, 'sheets'),
    };

    const labels = await reviewViews(options);
    expect(labels).toHaveLength(10);
    expect(new Set(labels.slice(0, 4).map((l) => l.split)).size).toBe(1);
    expect(labels.some((l) => l.split === 'holdout')).toBe(true);
    expect(labels[5]).toMatchObject({
      kind: 'room-view',
      show_id: null,
      visible_work_ids: ['unknown'],
      label_source: 'draft-manifest',
      needs_human_check: true,
    });
    expect(fs.existsSync(path.join(options.sheets, 'real-views-01.jpg'))).toBe(true);
    expect(fs.readFileSync(path.join(options.sheets, 'real-views-key.csv'), 'utf8')).toContain(
      '6,v5.jpg,CC0,A <room>',
    );

    const edited = readViewLabels(options.viewLabels);
    edited[5] = { ...edited[5], show_id: 'one', label_source: 'human', needs_human_check: false };
    fs.writeFileSync(options.viewLabels, JSON.stringify({ views: edited }));
    const again = await reviewViews(options);
    expect(again[5]).toMatchObject({ show_id: 'one', needs_human_check: false });
    expect(again[5].split).toBe(again[0].split);
  });
});
