import { describe, expect, it } from 'vitest';
import { classifyRatio } from '../../src/core/portfolio/compose';
import { composeWorkSlides as composeDeck } from '../fixtures/portfolio/work-slides';
import { buildSlideId } from '../../src/core/portfolio/ids';
import { createDefaultMaster, createDefaultVersion } from '../../src/core/portfolio/schema';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type Snapshot,
  type SnapshotShot,
  type SnapshotWork,
  type Version,
} from '../../src/core/portfolio/types';

function makeShot(
  id: string,
  width: number,
  height: number,
  overrides: Partial<SnapshotShot> = {},
): SnapshotShot {
  return {
    id,
    order: null,
    isCover: false,
    width,
    height,
    ratio: width / height,
    orientation: classifyRatio(width / height),
    variant: null,
    title: null,
    description: null,
    caption: null,
    imageKey: `img_${id}`,
    ...overrides,
  };
}

function makeWork(
  id: string,
  shots: SnapshotShot[],
  overrides: Partial<SnapshotWork> = {},
): SnapshotWork {
  return {
    id,
    projectIds: [],
    title: `Work ${id}`,
    creators: ['Marcel Broodthaers'],
    year: '2025',
    medium: 'oil on linen',
    dimensions: '100 × 80 cm',
    caption: '2025, oil on linen, 100 × 80 cm',
    description: null,
    shots,
    ...overrides,
  };
}

function makeSnapshot(works: SnapshotWork[]): Snapshot {
  return {
    schema: PORTFOLIO_SCHEMA_VERSION,
    artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
    projects: [],
    works,
  };
}

describe('composeDeck — pins surviving photo changes', () => {
  it('keeps pinned grouping and settings after adding a new cover and trailing photos', () => {
    const pinId = buildSlideId('work', 'w1', 'sh_2', 0);
    const master = createDefaultMaster(['w1']);
    const version: Version = {
      ...createDefaultVersion(),
      settings: { maxPhotosPerWork: 3 },
      slides: {
        [pinId]: {
          shots: ['sh_2', 'sh_3'],
          settings: { background: '#111111', showCaption: false },
        },
      },
    };

    const snapshot = makeSnapshot([
      makeWork('w1', [
        makeShot('sh_new_cover', 1600, 1000, { isCover: true, order: 1 }),
        makeShot('sh_2', 800, 1200, { order: 2 }),
        makeShot('sh_3', 800, 1200, { order: 3 }),
        makeShot('sh_4', 800, 1200, { order: 4 }),
      ]),
    ]);

    const deck = composeDeck({ snapshot, master, version });
    const pinnedSlide = deck.slides.find((s) => s.id === pinId);
    expect(pinnedSlide).toBeDefined();
    expect(pinnedSlide?.pinned).toBe(true);
    expect(pinnedSlide?.theme.background).toBe('#111111');
    expect(pinnedSlide?.theme.foreground).toBe('#FFFFFF');
    expect(pinnedSlide?.images.map((i) => i.shotId)).toEqual(['sh_2', 'sh_3']);
    expect(pinnedSlide?.images.every((i) => i.showCaption === false)).toBe(true);

    // Budget = 3, 2 pinned -> 1 unpinned (new cover) shown, total 3, zero duplicates.
    const allShots = deck.slides.flatMap((s) => s.images.map((i) => i.shotId));
    expect(allShots).toEqual(['sh_new_cover', 'sh_2', 'sh_3']);
  });

  it('drops missing shot from a 2-shot pin, keeps SlideId and settings, and falls back from pair layout', () => {
    const pinId = buildSlideId('work', 'w1', 'sh_1', 0);
    const version: Version = {
      ...createDefaultVersion(),
      slides: {
        [pinId]: {
          shots: ['sh_1', 'sh_gone'],
          settings: { layout: 'pair', background: '#F7F6F3' },
        },
      },
    };
    const snapshot = makeSnapshot([makeWork('w1', [makeShot('sh_1', 800, 1200, { isCover: true })])]);

    const deck = composeDeck({ snapshot, master: createDefaultMaster(['w1']), version });
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0].id).toBe(pinId);
    expect(deck.slides[0].pinned).toBe(true);
    expect(deck.slides[0].theme.background).toBe('#F7F6F3');
    expect(deck.slides[0].layoutId).toBe('opener');
    expect(deck.slides[0].images.map((i) => i.shotId)).toEqual(['sh_1']);
    expect(deck.warnings.map((w) => w.kind)).toEqual(['missing-shot-in-pin', 'layout-fallback']);
  });

  it('emits orphaned-pin without mutating version.slides when all pinned shots disappear', () => {
    const pinId = buildSlideId('work', 'w1', 'sh_gone', 0);
    const version: Version = {
      ...createDefaultVersion(),
      slides: {
        [pinId]: {
          shots: ['sh_gone_a', 'sh_gone_b'],
          settings: { background: '#D9D9D9' },
        },
      },
    };
    const before = structuredClone(version);
    const deck = composeDeck({
      snapshot: makeSnapshot([makeWork('w1', [makeShot('sh_ok', 800, 1200, { isCover: true })])]),
      master: createDefaultMaster(['w1']),
      version,
    });

    expect(version).toEqual(before);
    expect(deck.warnings.filter((w) => w.kind === 'orphaned-pin')).toHaveLength(1);
    expect(deck.warnings.filter((w) => w.kind === 'orphaned-pin')[0].slideId).toBe(pinId);
    expect(deck.warnings.some((w) => w.kind === 'missing-shot-in-pin')).toBe(false);
  });

  it('preserves a cross-work pinned pair even with pairPhotos: never and added photos', () => {
    const pinId = buildSlideId('work', 'w1', 'sh_a', 0);
    const version: Version = {
      ...createDefaultVersion(),
      settings: { pairPhotos: 'never' },
      slides: {
        [pinId]: {
          shots: ['sh_a', 'sh_b'],
          settings: { background: '#F7F6F3' },
        },
      },
    };
    const snapshot = makeSnapshot([
      makeWork('w1', [makeShot('sh_a', 800, 1200, { isCover: true }), makeShot('sh_a2', 800, 1200)]),
      makeWork('w2', [makeShot('sh_b', 800, 1200, { isCover: true }), makeShot('sh_b2', 800, 1200)]),
    ]);

    const deck = composeDeck({
      snapshot,
      master: createDefaultMaster(['w1', 'w2']),
      version,
    });
    const pinned = deck.slides.find((s) => s.id === pinId);
    expect(pinned?.pinned).toBe(true);
    expect(pinned?.role).toBe('pair');
    expect(pinned?.images.map((i) => i.shotId)).toEqual(['sh_a', 'sh_b']);
    expect(pinned?.images.map((i) => i.workId)).toEqual(['w1', 'w2']);
  });

  it('never repeats a shot listed in two hand-edited pins', () => {
    const pinA = buildSlideId('work', 'w1', 'sh_1', 0);
    const pinB = buildSlideId('work', 'w1', 'sh_2', 0);
    const version: Version = {
      ...createDefaultVersion(),
      slides: {
        [pinA]: { shots: ['sh_1', 'sh_shared'], settings: {} },
        [pinB]: { shots: ['sh_shared', 'sh_2'], settings: {} },
      },
    };
    const snapshot = makeSnapshot([
      makeWork('w1', [
        makeShot('sh_1', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sh_shared', 800, 1200, { order: 2 }),
        makeShot('sh_2', 800, 1200, { order: 3 }),
      ]),
    ]);

    const deck = composeDeck({ snapshot, master: createDefaultMaster(['w1']), version });
    const shown = deck.slides.flatMap((s) => s.images.map((i) => i.shotId));
    expect(new Set(shown).size).toBe(shown.length);
    expect(shown.sort()).toEqual(['sh_1', 'sh_2', 'sh_shared']);
    expect(deck.warnings.some((w) => w.kind === 'missing-shot-in-pin')).toBe(true);
  });

  it('retains pins on text-only slides and reports orphaned-pin when their source disappears', () => {
    const introId = buildSlideId('intro', 'intro', null, 0);
    const openerId = buildSlideId('project-opener', 'p_missing', null, 0);
    const version: Version = {
      ...createDefaultVersion(),
      slides: {
        [introId]: { shots: [], settings: { background: '#111111' } },
        [openerId]: { shots: [], settings: { background: '#D9D9D9' } },
      },
    };
    const master = {
      ...createDefaultMaster(['w1']),
      intro: { heading: 'Marcel Broodthaers', body: 'Bio', contact: 'studio@example.invalid' },
    };
    const deck = composeDeck({
      snapshot: makeSnapshot([makeWork('w1', [makeShot('sh_1', 800, 1200, { isCover: true })])]),
      master,
      version,
    });
    expect(deck.slides[0].id).toBe(introId);
    expect(deck.slides[0].pinned).toBe(true);
    expect(deck.slides[0].theme.background).toBe('#111111');
    expect(deck.warnings.map((w) => [w.kind, w.slideId])).toEqual([['orphaned-pin', openerId]]);
  });
});
