import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderDeck } from '../../src/core/layouts/renderer';
import {
  BUILT_IN_LAYOUT_MANIFESTS,
  classifyRatio,
} from '../../src/core/portfolio/compose';
import { composeWorkSlides as composeDeck } from '../fixtures/portfolio/work-slides';
import { buildSlideId } from '../../src/core/portfolio/ids';
import { setSlideSetting } from '../../src/core/portfolio/resolve';
import { createDefaultMaster, createDefaultVersion } from '../../src/core/portfolio/schema';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type Deck,
  type LayoutManifest,
  type LayoutRole,
  type Master,
  type Snapshot,
  type SnapshotProject,
  type SnapshotShot,
  type SnapshotWork,
  type Version,
} from '../../src/core/portfolio/types';
import {
  createPortfolioFixtureSnapshot,
  createPortfolioFixtureState,
} from '../fixtures/portfolio';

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

function makeProject(
  id: string,
  workIds: string[],
  overrides: Partial<SnapshotProject> = {},
): SnapshotProject {
  return {
    id,
    title: `Project ${id}`,
    year: '2025',
    openingDate: '2025-03-01',
    closingDate: '2025-05-01',
    venue: 'Example Gallery',
    city: 'Łódź',
    country: 'Poland',
    description: 'Curatorial description for Example Gallery.',
    workIds,
    ...overrides,
  };
}

function makeSnapshot(
  works: SnapshotWork[],
  projects: SnapshotProject[] = [],
): Snapshot {
  return {
    schema: PORTFOLIO_SCHEMA_VERSION,
    artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
    projects,
    works,
  };
}

/**
 * Strips `<style>...</style>`, `<title>...</title>`, and `alt="..."` attributes so text assertions
 * count only visible rendered body/caption content inside the slide HTML.
 */
function stripNonVisibleHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<title[\s\S]*?<\/title>/gi, '')
    .replace(/\salt="[^"]*"/gi, '');
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function extractRenderedImgSrcs(html: string): string[] {
  const srcs: string[] = [];
  const re = /<img\b[^>]*\ssrc="([^"]*)"/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    srcs.push(match[1]);
  }
  return srcs;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeUniqueLText(tag: string): string {
  return `${tag}-PARA-1 ${'Alpha sentence for layout. '.repeat(20)}\n\n${tag}-PARA-2 ${'Beta sentence for layout. '.repeat(20)}`.trim();
}

function makeUniqueXLText(tag: string): string {
  return [
    `${tag}-XL-P1 ${'Opening paragraph text. '.repeat(48)}`.trim(),
    `${tag}-XL-P2 ${'Continuation paragraph text. '.repeat(48)}`.trim(),
  ].join('\n\n');
}

describe('R1 regressions — composer & P5 render integration', () => {
  it('B1: composed deck renders each text once through P5 across tiers, orientations, pairs, and fixture vault', () => {
    const workVertS = makeWork('wv_s', [makeShot('sh_vs', 800, 1200, { isCover: true })], {
      title: 'UNIQ_TITLE_VS',
      description: 'UNIQ_DESC_VS_SHORT',
    });
    const workVertM = makeWork('wv_m', [makeShot('sh_vm', 800, 1200, { isCover: true })], {
      title: 'UNIQ_TITLE_VM',
      description: `UNIQ_DESC_VM ${'word '.repeat(75)}`.trim(),
    });
    const workSqS = makeWork('wsq_s', [makeShot('sh_sqs', 1000, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_SQS',
      description: 'UNIQ_DESC_SQS_SHORT',
    });
    const workHorizS = makeWork('wh_s', [makeShot('sh_hs', 1600, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_HS',
      description: 'UNIQ_DESC_HS_SHORT',
    });
    const workHorizM = makeWork('wh_m', [makeShot('sh_hm', 1600, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_HM',
      description: `UNIQ_DESC_HM ${'phrase '.repeat(60)}`.trim(),
    });
    const workHorizL = makeWork('wh_l', [makeShot('sh_hl', 1600, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_HL',
      description: makeUniqueLText('UNIQ_DESC_HL'),
    });
    const workHorizXL = makeWork('wh_xl', [makeShot('sh_hxl', 1600, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_HXL',
      description: makeUniqueXLText('UNIQ_DESC_HXL'),
    });
    const workPairSame = makeWork(
      'wp_same',
      [
        makeShot('sh_ps1', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sh_ps2', 800, 1200, { order: 2 }),
      ],
      {
        title: 'UNIQ_TITLE_PAIR_SAME',
        description: 'UNIQ_DESC_PAIR_SAME',
      },
    );
    const workPairCrossA = makeWork(
      'wp_ca',
      [makeShot('sh_ca', 800, 1200, { isCover: true })],
      { projectIds: ['p_cross'], title: 'UNIQ_TITLE_CROSS_A', description: 'UNIQ_DESC_CROSS_A' },
    );
    const workPairCrossB = makeWork(
      'wp_cb',
      [makeShot('sh_cb', 800, 1200, { isCover: true })],
      { projectIds: ['p_cross'], title: 'UNIQ_TITLE_CROSS_B', description: 'UNIQ_DESC_CROSS_B' },
    );
    const workFullBleed = makeWork('wh_fb', [makeShot('sh_hfb', 1600, 1000, { isCover: true })], {
      title: 'UNIQ_TITLE_FB',
      description: 'UNIQ_DESC_FB_HIDDEN',
    });

    const fbSlideId = buildSlideId('work', 'wh_fb', 'sh_hfb', 0);
    const allWorks = [
      workVertS,
      workVertM,
      workSqS,
      workHorizS,
      workHorizM,
      workHorizL,
      workHorizXL,
      workPairSame,
      workPairCrossA,
      workPairCrossB,
      workFullBleed,
    ];
    const snapshot = makeSnapshot(allWorks, [
      makeProject('p_cross', ['wp_ca', 'wp_cb'], { description: null }),
    ]);
    const master = createDefaultMaster(allWorks.map((w) => w.id));
    const version: Version = {
      ...createDefaultVersion(),
      slides: {
        [fbSlideId]: {
          shots: ['sh_hfb'],
          settings: { variant: 'full-bleed', showDescription: false },
        },
      },
    };

    const deck = composeDeck({ snapshot, master, version });
    const rendered = renderDeck(deck, { fontMode: 'none' });
    const visibleHtml = stripNonVisibleHtml(rendered.html);

    for (const marker of [
      'UNIQ_DESC_VS_SHORT',
      'UNIQ_DESC_VM',
      'UNIQ_DESC_SQS_SHORT',
      'UNIQ_DESC_HS_SHORT',
      'UNIQ_DESC_HM',
      'UNIQ_DESC_HL-PARA-1',
      'UNIQ_DESC_HL-PARA-2',
      'UNIQ_DESC_HXL-XL-P1',
      'UNIQ_DESC_HXL-XL-P2',
      'UNIQ_DESC_PAIR_SAME',
      'UNIQ_DESC_CROSS_A',
      'UNIQ_DESC_CROSS_B',
    ]) {
      expect(countOccurrences(visibleHtml, marker), marker).toBe(1);
    }

    // Titles appear once across single-photo, pair, opener, and continuation slides (no repeated titles).
    for (const singleTitle of [
      'UNIQ_TITLE_VS',
      'UNIQ_TITLE_VM',
      'UNIQ_TITLE_SQS',
      'UNIQ_TITLE_HS',
      'UNIQ_TITLE_HM',
      'UNIQ_TITLE_HL',
      'UNIQ_TITLE_HXL',
      'UNIQ_TITLE_PAIR_SAME',
      'UNIQ_TITLE_CROSS_A',
      'UNIQ_TITLE_CROSS_B',
    ]) {
      expect(countOccurrences(visibleHtml, singleTitle), singleTitle).toBe(1);
    }

    // Horizontal M/L/XL lead works use opener/photo-right (never auto text-left or work-text).
    for (const workId of ['wh_m', 'wh_l', 'wh_xl']) {
      const leadSlide = deck.slides.find((s) => s.sourceId === workId && s.kind === 'work');
      expect(leadSlide?.role, workId).toBe('opener');
      expect(leadSlide?.variant, workId).toBe('photo-right');
    }

    // Full bleed is the picture alone: no title, no description.
    expect(countOccurrences(visibleHtml, 'UNIQ_TITLE_FB')).toBe(0);
    expect(countOccurrences(visibleHtml, 'UNIQ_DESC_FB_HIDDEN')).toBe(0);

    // Real shared fixture vault deck rendered through P5: no duplicate descriptions.
    const fixtureSnap = createPortfolioFixtureSnapshot();
    const fixtureState = createPortfolioFixtureState();
    const fixtureDeck = composeDeck({
      snapshot: fixtureSnap,
      master: fixtureState.master,
      version: fixtureState.versions[0],
    });
    const fixtureHtml = stripNonVisibleHtml(renderDeck(fixtureDeck, { fontMode: 'none' }).html);
    for (const slide of fixtureDeck.slides) {
      if (slide.text.description && slide.images.length > 0) {
        const snippet = slide.text.description.slice(0, 48);
        expect(countOccurrences(fixtureHtml, snippet), `${slide.id}: ${snippet}`).toBe(1);
      }
      if (slide.text.title && slide.images.length > 0) {
        expect(slide.images.every((img) => img.title !== slide.text.title)).toBe(true);
      }
    }
  });

  it('B2: three-photo and four-photo pins split cleanly and render every photo in P5 HTML', () => {
    const shots = [
      makeShot('sh_a', 800, 1200, { isCover: true, order: 1 }),
      makeShot('sh_b', 800, 1200, { order: 2 }),
      makeShot('sh_c', 800, 1200, { order: 3 }),
      makeShot('sh_d', 800, 1200, { order: 4 }),
    ];
    const work = makeWork('w_multi', shots);
    const snapshot = makeSnapshot([work]);
    const master = createDefaultMaster(['w_multi']);

    for (const pinnedIds of [
      ['sh_a', 'sh_b', 'sh_c'],
      ['sh_a', 'sh_b', 'sh_c', 'sh_d'],
    ]) {
      const pinId = buildSlideId('work', 'w_multi', 'sh_a', 0);
      const version: Version = {
        ...createDefaultVersion(),
        slides: {
          [pinId]: {
            shots: pinnedIds,
            settings: { background: '#F7F6F3' },
          },
        },
      };
      const deck = composeDeck({ snapshot, master, version });
      const rendered = renderDeck(deck, { fontMode: 'none' });
      const imgSrcs = extractRenderedImgSrcs(rendered.html);

      expect(deck.warnings.some((w) => w.kind === 'layout-fallback')).toBe(true);
      expect(new Set(deck.slides.map((s) => s.id)).size).toBe(deck.slides.length);
      expect(imgSrcs.length).toBeGreaterThanOrEqual(pinnedIds.length);
      for (const id of pinnedIds) {
        expect(imgSrcs).toContain(`img_${id}`);
      }
      // Split overflow chunk keeps the pin's background setting.
      for (const slide of deck.slides) {
        if (slide.images.some((img) => pinnedIds.includes(img.shotId))) {
          expect(slide.theme.background).toBe('#F7F6F3');
        }
      }
    }

    // Custom 3-photo layout keeps all 3 on one slide without splitting.
    const trioLayout: LayoutManifest = {
      schema: 1,
      id: 'trio-grid',
      name: 'Three photos',
      role: 'pair',
      variants: ['equal-height'],
      images: { min: 1, max: 3 },
      textTiers: ['none', 'S'],
    };
    const pinId = buildSlideId('work', 'w_multi', 'sh_a', 0);
    const trioDeck = composeDeck({
      snapshot,
      master,
      version: {
        ...createDefaultVersion(),
        slides: {
          [pinId]: { shots: ['sh_a', 'sh_b', 'sh_c'], settings: { layout: 'trio-grid' } },
        },
      },
      layouts: { 'trio-grid': trioLayout },
    });
    expect(trioDeck.slides[0].layoutId).toBe('trio-grid');
    expect(trioDeck.slides[0].images.map((i) => i.shotId)).toEqual(['sh_a', 'sh_b', 'sh_c']);

    // Default role layout assigned to an incompatible custom layout falls back to built-in.
    const soloOnlyPair: LayoutManifest = {
      schema: 1,
      id: 'bad-pair',
      name: 'Bad Pair',
      role: 'pair',
      variants: ['equal-height'],
      images: { min: 1, max: 1 },
      textTiers: ['none', 'S'],
    };
    const roleFallbackDeck = composeDeck({
      snapshot: makeSnapshot([makeWork('w2', shots.slice(0, 2))]),
      master: createDefaultMaster(['w2']),
      version: {
        ...createDefaultVersion(),
        settings: { layouts: { pair: 'bad-pair' } },
      },
      layouts: { 'bad-pair': soloOnlyPair },
    });
    expect(roleFallbackDeck.slides[0].layoutId).toBe('pair');
    expect(roleFallbackDeck.slides[0].images).toHaveLength(2);
    expect(roleFallbackDeck.warnings.some((w) => w.kind === 'layout-fallback')).toBe(true);
  });

  it('B3: description override survives splitting (Version off + slide/photo on for L and XL)', () => {
    const lDesc = makeUniqueLText('B3_L');
    const xlDesc = makeUniqueXLText('B3_XL');

    const hL = makeWork('w_hl', [makeShot('sh_hl', 1600, 1000, { isCover: true })], {
      description: lDesc,
    });
    const hXL = makeWork('w_hxl', [makeShot('sh_hxl', 1600, 1000, { isCover: true })], {
      description: xlDesc,
    });
    const vXL = makeWork('w_vxl', [makeShot('sh_vxl', 800, 1200, { isCover: true })], {
      description: xlDesc,
    });

    const master = createDefaultMaster(['w_hl', 'w_hxl', 'w_vxl']);

    // Case 1: photo override showDescription: true while Version is false
    const byPhotoVersion: Version = {
      ...createDefaultVersion(),
      settings: { showDescription: false },
      shots: {
        sh_hl: { showDescription: true },
        sh_hxl: { showDescription: true },
        sh_vxl: { showDescription: true },
      },
    };
    const byPhotoDeck = composeDeck({
      snapshot: makeSnapshot([hL, hXL, vXL]),
      master,
      version: byPhotoVersion,
    });
    const byPhotoHtml = stripNonVisibleHtml(renderDeck(byPhotoDeck, { fontMode: 'none' }).html);
    expect(countOccurrences(byPhotoHtml, 'B3_L-PARA-1')).toBe(1);
    expect(countOccurrences(byPhotoHtml, 'B3_L-PARA-2')).toBe(1);
    expect(countOccurrences(byPhotoHtml, 'B3_XL-XL-P1')).toBe(2); // hXL + vXL
    expect(countOccurrences(byPhotoHtml, 'B3_XL-XL-P2')).toBe(2); // hXL + vXL continuations

    // Case 2: slide override showDescription: true while Version is false
    const slHL = buildSlideId('work', 'w_hl', 'sh_hl', 0);
    const slHXL = buildSlideId('work', 'w_hxl', 'sh_hxl', 0);
    const slVXL = buildSlideId('work', 'w_vxl', 'sh_vxl', 0);
    const bySlideVersion: Version = {
      ...createDefaultVersion(),
      settings: { showDescription: false },
      slides: {
        [slHL]: { shots: ['sh_hl'], settings: { showDescription: true } },
        [slHXL]: { shots: ['sh_hxl'], settings: { showDescription: true } },
        [slVXL]: { shots: ['sh_vxl'], settings: { showDescription: true } },
      },
    };
    const bySlideDeck = composeDeck({
      snapshot: makeSnapshot([hL, hXL, vXL]),
      master,
      version: bySlideVersion,
    });
    const hLSlide = bySlideDeck.slides.find((s) => s.sourceId === 'w_hl' && s.kind === 'work');
    expect(hLSlide?.role).toBe('opener');
    expect(hLSlide?.variant).toBe('photo-right');
    expect(hLSlide?.text.description).toContain('B3_L-PARA-1');
    expect(bySlideDeck.slides.filter((s) => s.kind === 'continuation' && s.text.description)).toHaveLength(2);

    // Explicit showDescription: false on derived continuation DOES hide that slide's text.
    const vxlContId = buildSlideId('continuation', 'w_vxl', 'sh_vxl', 1);
    const hideDerived: Version = {
      ...bySlideVersion,
      slides: {
        ...bySlideVersion.slides,
        [vxlContId]: { shots: [], settings: { showDescription: false } },
      },
    };
    const hideDerivedDeck = composeDeck({
      snapshot: makeSnapshot([hL, hXL, vXL]),
      master,
      version: hideDerived,
    });
    const hiddenCont = hideDerivedDeck.slides.find((s) => s.id === vxlContId);
    expect(hiddenCont?.text.description).toBeUndefined();

    // Explicit work-text pin with showDescription: false also hides the pinned work-text description.
    const hxlTextId = buildSlideId('work-text', 'w_hxl', 'sh_hxl', 0);
    const hidePinnedWorkTextDeck = composeDeck({
      snapshot: makeSnapshot([hXL]),
      master: createDefaultMaster(['w_hxl']),
      version: {
        ...createDefaultVersion(),
        slides: {
          [hxlTextId]: { shots: [], settings: { showDescription: false } },
        },
      },
    });
    const hiddenWorkText = hidePinnedWorkTextDeck.slides.find((s) => s.id === hxlTextId);
    expect(hiddenWorkText?.text.description).toBeUndefined();
  });

  it('M1: slide IDs stay unique and orphaned pins are never reused (repro + property test)', () => {
    const sh1PinId = buildSlideId('work', 'w1', 'sh_1', 0);
    const snapshot = makeSnapshot([
      makeWork('w1', [
        makeShot('sh_1', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sh_2', 800, 1200, { order: 2 }),
        makeShot('sh_3', 800, 1200, { order: 3 }),
      ]),
    ]);
    const master = createDefaultMaster(['w1']);

    // Pin derived from sh_1 edited to hold only sh_2 while sh_1 stays visible.
    const editedVersion: Version = {
      ...createDefaultVersion(),
      settings: { pairPhotos: 'never' },
      slides: {
        [sh1PinId]: { shots: ['sh_2'], settings: { background: '#111111' } },
      },
    };
    const editedDeck = composeDeck({ snapshot, master, version: editedVersion });
    expect(new Set(editedDeck.slides.map((s) => s.id)).size).toBe(editedDeck.slides.length);
    const sh2Slide = editedDeck.slides.find((s) => s.images[0]?.shotId === 'sh_2')!;
    const sh1Slide = editedDeck.slides.find((s) => s.images[0]?.shotId === 'sh_1')!;
    expect(sh2Slide.id).toBe(sh1PinId);
    expect(sh2Slide.theme.background).toBe('#111111');
    expect(sh1Slide.id).not.toBe(sh1PinId);
    expect(sh1Slide.theme.background).toBe('#FFFFFF');

    // Hide sh_2 -> pin becomes orphaned-pin and must NOT steal sh_1.
    const hiddenDeck = composeDeck({
      snapshot,
      master,
      version: { ...editedVersion, hiddenShots: ['sh_2'] },
    });
    expect(new Set(hiddenDeck.slides.map((s) => s.id)).size).toBe(hiddenDeck.slides.length);
    expect(hiddenDeck.warnings.some((w) => w.kind === 'orphaned-pin' && w.slideId === sh1PinId)).toBe(
      true,
    );
    const sh1AfterHide = hiddenDeck.slides.find((s) => s.images[0]?.shotId === 'sh_1')!;
    expect(sh1AfterHide.id).not.toBe(sh1PinId);
    expect(sh1AfterHide.theme.background).toBe('#FFFFFF');

    // Restore sh_2 -> pin re-applies cleanly.
    const restoredDeck = composeDeck({ snapshot, master, version: editedVersion });
    expect(restoredDeck).toEqual(editedDeck);

    // Seeded property test over edited, hidden, restored, and multi-photo pins.
    const rng = mulberry32(20261230);
    const propSnap = makeSnapshot([
      makeWork('wa', [
        makeShot('sa1', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sa2', 800, 1200, { order: 2 }),
        makeShot('sa3', 1600, 1000, { order: 3 }),
      ], { projectIds: ['p1'], description: makeUniqueXLText('PROP_A') }),
      makeWork('wb', [
        makeShot('sb1', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sb2', 800, 1200, { order: 2 }),
      ], { projectIds: ['p1'], description: 'Short B.' }),
    ], [makeProject('p1', ['wa', 'wb'])]);
    const propMaster = createDefaultMaster(['wa', 'wb']);
    const shotPool = ['sa1', 'sa2', 'sa3', 'sb1', 'sb2'];

    for (let trial = 0; trial < 40; trial += 1) {
      const version = createDefaultVersion();
      const hidden: string[] = [];
      for (const s of shotPool) {
        if (rng() < 0.25) hidden.push(s);
      }
      version.hiddenShots = hidden;

      const pinCount = Math.floor(rng() * 4);
      for (let p = 0; p < pinCount; p += 1) {
        const fakeLead = shotPool[Math.floor(rng() * shotPool.length)];
        const pinId = buildSlideId('work', p % 2 === 0 ? 'wa' : 'wb', fakeLead, 0);
        const sz = 1 + Math.floor(rng() * 3);
        const pinShots: string[] = [];
        for (let k = 0; k < sz; k += 1) {
          pinShots.push(shotPool[Math.floor(rng() * shotPool.length)]);
        }
        version.slides[pinId] = { shots: pinShots, settings: { background: '#F7F6F3' } };
      }

      const deck: Deck = composeDeck({ snapshot: propSnap, master: propMaster, version });
      const ids = deck.slides.map((s) => s.id);
      expect(new Set(ids).size, `trial ${trial}`).toBe(ids.length);
    }
  });

  it('M2: pinning an automatic pair preserves project opener, slide count, descriptions, and per-work budget', () => {
    const w1 = makeWork('w1', [makeShot('sh_1', 800, 1200, { isCover: true })], {
      projectIds: ['p1'],
      description: 'Work one note.',
    });
    const w2 = makeWork('w2', [makeShot('sh_2', 800, 1200, { isCover: true })], {
      projectIds: ['p1'],
      description: 'Work two note.',
    });
    const project = makeProject('p1', ['w1', 'w2'], {
      description: 'Exhibition opener description.',
    });
    const snapshot = makeSnapshot([w1, w2], [project]);
    const master = createDefaultMaster(['w1', 'w2']);

    const unpinned = composeDeck({ snapshot, master, version: createDefaultVersion() });
    const pairSlide = unpinned.slides.find((s) => s.role === 'pair')!;
    expect(unpinned.slides.some((s) => s.kind === 'project-opener')).toBe(true);

    const pinned = composeDeck({
      snapshot,
      master,
      version: {
        ...createDefaultVersion(),
        slides: {
          [pairSlide.id]: {
            shots: ['sh_1', 'sh_2'],
            settings: { background: '#F7F6F3' },
          },
        },
      },
    });
    expect(pinned.slides.map((s) => s.kind)).toEqual(unpinned.slides.map((s) => s.kind));
    expect(pinned.slides.some((s) => s.kind === 'project-opener')).toBe(true);
    expect(pinned.slides.find((s) => s.id === pairSlide.id)?.theme.background).toBe('#F7F6F3');

    // Cross-work pin where w2 has extra photos & description: count pinned shot against maxPhotosPerWork and don't repeat desc.
    const w2Extra = makeWork(
      'w2',
      [
        makeShot('sh_2', 800, 1200, { isCover: true, order: 1 }),
        makeShot('sh_2b', 800, 1200, { order: 2 }),
        makeShot('sh_2c', 800, 1200, { order: 3 }),
      ],
      { projectIds: ['p1'], description: 'UNIQUE_W2_ARTWORK_DESC' },
    );
    const crossVersion: Version = {
      ...createDefaultVersion(),
      settings: { maxPhotosPerWork: 2 },
      slides: {
        [buildSlideId('work', 'w1', 'sh_1', 0)]: {
          shots: ['sh_1', 'sh_2'],
          settings: {},
        },
      },
    };
    const crossDeck = composeDeck({
      snapshot: makeSnapshot([w1, w2Extra], [project]),
      master,
      version: crossVersion,
    });
    const w2Shown = crossDeck.slides.flatMap((s) => s.images.filter((i) => i.workId === 'w2'));
    expect(w2Shown.map((i) => i.shotId)).toEqual(['sh_2', 'sh_2b']);
    const rendered = stripNonVisibleHtml(renderDeck(crossDeck, { fontMode: 'none' }).html);
    expect(countOccurrences(rendered, 'UNIQUE_W2_ARTWORK_DESC')).toBe(1);
  });

  it('M3: pin photo order survives catalogue and version reorder', () => {
    const w1 = makeWork('w1', [
      makeShot('sh_1', 800, 1200, { isCover: true, order: 1 }),
      makeShot('sh_2', 800, 1200, { order: 2 }),
      makeShot('sh_3', 800, 1200, { order: 3 }),
    ]);
    const w2 = makeWork('w2', [makeShot('sh_4', 800, 1200, { isCover: true, order: 1 })]);
    const snapshot = makeSnapshot([w1, w2]);
    const master = createDefaultMaster(['w1', 'w2']);

    const sameWorkPinId = buildSlideId('work', 'w1', 'sh_3', 0);
    const sameWorkDeck = composeDeck({
      snapshot,
      master,
      version: {
        ...createDefaultVersion(),
        slides: { [sameWorkPinId]: { shots: ['sh_3', 'sh_2'], settings: {} } },
      },
    });
    expect(sameWorkDeck.slides.find((s) => s.id === sameWorkPinId)?.images.map((i) => i.shotId)).toEqual([
      'sh_3',
      'sh_2',
    ]);

    const crossPinId = buildSlideId('work', 'w2', 'sh_4', 0);
    const orderA = composeDeck({
      snapshot,
      master,
      version: {
        ...createDefaultVersion(),
        order: ['w1', 'w2'],
        slides: { [crossPinId]: { shots: ['sh_4', 'sh_2'], settings: {} } },
      },
    });
    const orderB = composeDeck({
      snapshot,
      master,
      version: {
        ...createDefaultVersion(),
        order: ['w2', 'w1'],
        slides: { [crossPinId]: { shots: ['sh_4', 'sh_2'], settings: {} } },
      },
    });
    expect(orderA.slides.find((s) => s.id === crossPinId)?.images.map((i) => i.shotId)).toEqual([
      'sh_4',
      'sh_2',
    ]);
    expect(orderB.slides.find((s) => s.id === crossPinId)?.images.map((i) => i.shotId)).toEqual([
      'sh_4',
      'sh_2',
    ]);
  });

  it('M4: emits work-omitted warning when only photo is claimed and preserves caption/description when present', () => {
    const wIntro = makeWork('w_intro', [makeShot('sh_shared', 800, 1200, { isCover: true })], {
      title: 'Claimed Work',
      description: 'CLAIMED_WORK_DESC',
      dimensions: '50 × 40 cm',
      caption: '2025, oil on linen, 50 × 40 cm',
    });
    const wBare = makeWork('w_bare', [makeShot('sh_bare', 800, 1200, { isCover: true })], {
      title: 'Bare Claimed Work',
      description: null,
      year: null,
      medium: null,
      dimensions: null,
      caption: null,
    });
    const wHolder = makeWork('w_holder', [makeShot('sh_bare', 800, 1200, { isCover: true })], {
      title: 'Holder Work',
    });

    const master: Master = {
      ...createDefaultMaster(['w_intro', 'w_holder', 'w_bare']),
      intro: { heading: 'Marcel Broodthaers', body: 'Bio', contact: '', shotId: 'sh_shared' },
    };
    const deck = composeDeck({
      snapshot: makeSnapshot([wIntro, wHolder, wBare]),
      master,
      version: createDefaultVersion(),
    });

    const omitted = deck.warnings.filter((w) => w.kind === 'work-omitted');
    expect(omitted.map((w) => w.workId)).toEqual(['w_intro', 'w_bare']);

    const fallbackSlide = deck.slides.find(
      (s) => s.kind === 'work-text' && s.sourceId === 'w_intro',
    );
    expect(fallbackSlide).toBeDefined();
    expect(fallbackSlide?.text.title).toBe('Claimed Work');
    expect(fallbackSlide?.text.description).toBe('CLAIMED_WORK_DESC');
    expect(fallbackSlide?.text.year).toBe('2025');
    expect(fallbackSlide?.text.meta).toBe('oil on linen, 50 × 40 cm');
    expect(fallbackSlide?.text.contact).toBeUndefined();

    const html = stripNonVisibleHtml(renderDeck(deck, { fontMode: 'none' }).html);
    expect(countOccurrences(html, 'CLAIMED_WORK_DESC')).toBe(1);
    expect(deck.slides.some((s) => s.sourceId === 'w_bare')).toBe(false);
  });

  it('M6: text-slide description override survives splitting and cover change via anchor', () => {
    const xlDesc = makeUniqueXLText('M6_XL');
    const oldTextId = buildSlideId('work-text', 'w1', 'sh_old', 0);
    const oldContId = buildSlideId('continuation', 'w1', 'sh_old', 1);

    let version: Version = {
      ...createDefaultVersion(),
      settings: { showDescription: false },
    };
    version = setSlideSetting(version, oldTextId, 'showDescription', true, {
      shots: [],
      anchor: { kind: 'work-text', sourceId: 'w1', pageIndex: 0, leadShotId: 'sh_old' },
    });
    version = setSlideSetting(version, oldTextId, 'background', '#111111');
    version = setSlideSetting(version, oldContId, 'background', '#D9D9D9', {
      shots: [],
      anchor: { kind: 'continuation', sourceId: 'w1', pageIndex: 1, leadShotId: 'sh_old' },
    });

    const afterCoverChange = makeSnapshot([
      makeWork(
        'w1',
        [
          makeShot('sh_new', 1600, 1000, { isCover: true, order: 1 }),
          makeShot('sh_old', 1600, 1000, { order: 2 }),
        ],
        { description: xlDesc },
      ),
    ]);

    const deck = composeDeck({
      snapshot: afterCoverChange,
      master: createDefaultMaster(['w1']),
      version,
    });
    expect(deck.warnings.filter((w) => w.kind === 'orphaned-pin')).toEqual([]);

    const workTextSlide = deck.slides.find((s) => s.kind === 'work-text')!;
    const contSlide = deck.slides.find((s) => s.kind === 'continuation')!;
    expect(workTextSlide.id).toBe(oldTextId);
    expect(workTextSlide.pinned).toBe(true);
    expect(workTextSlide.theme.background).toBe('#111111');
    expect(workTextSlide.text.description).toContain('M6_XL-XL-P1');
    expect(contSlide.id).toBe(oldContId);
    expect(contSlide.pinned).toBe(true);
    expect(contSlide.theme.background).toBe('#D9D9D9');
    expect(contSlide.text.description).toContain('M6_XL-XL-P2');
  });

  it('minors: built-in manifests equal layout.json, full-bleed guards descriptions, intro warns when missing/hidden', () => {
    for (const role of ['opener', 'pair', 'wide'] as LayoutRole[]) {
      const jsonPath = path.resolve(process.cwd(), 'resources', 'layouts', role, 'layout.json');
      const onDisk = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as LayoutManifest;
      expect(BUILT_IN_LAYOUT_MANIFESTS[role]).toEqual(onDisk);
    }

    // wide/full-bleed with description falls back cleanly instead of dropping text.
    const fbWork = makeWork('w_fb', [makeShot('sh_fb', 1600, 1000, { isCover: true })], {
      description: 'MUST_NOT_BE_DROPPED',
    });
    const fbSlideId = buildSlideId('work', 'w_fb', 'sh_fb', 0);
    const fbDeck = composeDeck({
      snapshot: makeSnapshot([fbWork]),
      master: createDefaultMaster(['w_fb']),
      version: {
        ...createDefaultVersion(),
        slides: { [fbSlideId]: { shots: ['sh_fb'], settings: { variant: 'full-bleed' } } },
      },
    });
    expect(fbDeck.slides[0].variant).toBe('text-below');
    expect(fbDeck.warnings.some((w) => w.kind === 'layout-fallback')).toBe(true);
    expect(stripNonVisibleHtml(renderDeck(fbDeck, { fontMode: 'none' }).html)).toContain(
      'MUST_NOT_BE_DROPPED',
    );

    // wide/full-bleed with showDescription: false stays full-bleed with no warning.
    const fbOkDeck = composeDeck({
      snapshot: makeSnapshot([fbWork]),
      master: createDefaultMaster(['w_fb']),
      version: {
        ...createDefaultVersion(),
        slides: {
          [fbSlideId]: {
            shots: ['sh_fb'],
            settings: { variant: 'full-bleed', showDescription: false },
          },
        },
      },
    });
    expect(fbOkDeck.slides[0].variant).toBe('full-bleed');
    expect(fbOkDeck.warnings.filter((w) => w.kind === 'layout-fallback')).toEqual([]);

    // Missing and hidden intro photos emit missing-intro-photo; explicit null emits nothing.
    const introMaster: Master = {
      ...createDefaultMaster(['w_fb']),
      intro: { heading: 'Marcel Broodthaers', body: 'Bio', contact: '', shotId: 'sh_missing' },
    };
    const missingIntroDeck = composeDeck({
      snapshot: makeSnapshot([fbWork]),
      master: introMaster,
      version: createDefaultVersion(),
    });
    expect(missingIntroDeck.warnings.some((w) => w.kind === 'missing-intro-photo')).toBe(true);

    const hiddenIntroDeck = composeDeck({
      snapshot: makeSnapshot([fbWork]),
      master: { ...introMaster, intro: { ...introMaster.intro, shotId: 'sh_fb' } },
      version: { ...createDefaultVersion(), hiddenShots: ['sh_fb'] },
    });
    expect(hiddenIntroDeck.warnings.some((w) => w.kind === 'missing-intro-photo')).toBe(true);

    const clearedIntroDeck = composeDeck({
      snapshot: makeSnapshot([fbWork]),
      master: { ...introMaster, intro: { ...introMaster.intro, shotId: 'sh_fb' } },
      version: { ...createDefaultVersion(), intro: { shotId: null } },
    });
    expect(clearedIntroDeck.warnings.some((w) => w.kind === 'missing-intro-photo')).toBe(false);
  });
});
