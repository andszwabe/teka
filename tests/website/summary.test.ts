import { describe, expect, it } from 'vitest';
import type { Snapshot, SnapshotShot, SnapshotWork } from '../../src/core/portfolio/types';
import { planWebsiteKit, renderWebsiteKit, WEBSITE_CATALOGUE_FILE } from '../../src/core/website/kit';
import { summarizeWebsiteKit } from '../../src/core/website/summary';

const shot = (id: string, caption: string | null = null): SnapshotShot => ({
  id,
  order: null,
  isCover: false,
  width: 1600,
  height: 1000,
  ratio: 1.6,
  orientation: 'horizontal',
  variant: null,
  title: null,
  description: null,
  caption,
  imageKey: `img-${id}`,
});

const work = (id: string, shots: string[], extra: Partial<SnapshotWork> = {}): SnapshotWork => ({
  id,
  projectIds: [],
  title: `Study ${id}`,
  creators: ['Marcel Broodthaers'],
  year: '1968',
  medium: 'Oil on canvas',
  dimensions: '40 x 30 cm',
  caption: null,
  description: 'A study.',
  shots: shots.map((s) => shot(s)),
  ...extra,
});

const snapshot = (works: SnapshotWork[], artist = 'Marcel Broodthaers'): Snapshot => ({
  schema: 1,
  artist: { name: artist, bio: null, contact: null },
  projects: [],
  works,
});

function catalogueOf(value: Snapshot): string {
  const plan = planWebsiteKit(value);
  const sizes = new Map(plan.images.map((i) => [i.shotId, { width: 800, height: 500 }]));
  return renderWebsiteKit(value, plan, sizes).get(WEBSITE_CATALOGUE_FILE)!;
}

describe('website kit summary', () => {
  it('counts works and photos, counting a photo of two works once', () => {
    const summary = summarizeWebsiteKit(
      snapshot([work('a', ['s1', 'shared']), work('b', ['shared'])]),
      null,
    );
    expect(summary.workCount).toBe(2);
    expect(summary.imageCount).toBe(2);
    expect(summary.works).toEqual([
      { name: 'Study a', imageCount: 2 },
      { name: 'Study b', imageCount: 1 },
    ]);
    expect(summary.comparison).toEqual({ status: 'none' });
  });

  it('lists blank texts', () => {
    const value = snapshot(
      [work('a', ['s1'], { title: '', year: null, medium: ' ' }), work('b', ['s2'])],
      '',
    );
    value.projects = [
      {
        id: 'e1',
        title: 'Example show',
        year: '1968',
        openingDate: null,
        closingDate: null,
        venue: 'Example Gallery',
        city: null,
        country: null,
        description: null,
        workIds: ['b'],
      },
    ];
    const { missing } = summarizeWebsiteKit(value, null);
    expect(missing).toEqual({
      artistName: true,
      works: [{ name: 'Untitled', fields: ['title', 'year', 'medium'] }],
      events: [{ name: 'Example show', fields: ['city', 'country', 'description'] }],
      photoCaptions: 2,
      photoDescriptions: 2,
    });
  });

  it('reports no changes against an identical kit, whatever the exported sizes', () => {
    const value = snapshot([work('a', ['s1'])]);
    expect(summarizeWebsiteKit(value, catalogueOf(value)).comparison).toEqual({
      status: 'compared',
      changes: {
        added: [],
        removed: [],
        changed: [],
        events: [],
        artistName: false,
        workOrder: false,
      },
    });
  });

  it('reports added, removed, changed and reordered works', () => {
    const before = snapshot([
      work('a', ['s1', 's2']),
      work('b', ['s3']),
      work('gone', ['s4']),
    ]);
    const after = snapshot([
      work('b', ['s3'], { shots: [shot('s3', 'Detail')] }),
      work('a', ['s1', 's5', 's6'], { year: '1969' }),
      work('new', ['s7']),
    ]);
    expect(summarizeWebsiteKit(after, catalogueOf(before)).comparison).toEqual({
      status: 'compared',
      changes: {
        added: ['Study new'],
        removed: ['Study gone'],
        changed: [
          { name: 'Study b', parts: ['photo texts'] },
          { name: 'Study a', parts: ['year', '2 photos added', '1 photo removed'] },
        ],
        events: [],
        artistName: false,
        workOrder: true,
      },
    });
  });

  it('does not invent a history from a catalogue it cannot compare with', () => {
    const value = snapshot([work('a', ['s1'])]);
    for (const text of ['', 'not json', '{"format":"teka-website-kit","version":1,"works":[]}']) {
      expect(summarizeWebsiteKit(value, text).comparison).toEqual({ status: 'unreadable' });
    }
  });
});
