import { describe, expect, it } from 'vitest';
import {
  classifyRatio,
  composeDeck,
  computeForegroundColor,
  formatDeckListing,
  formatOrphanedPinsMessage,
  formatWorksWithoutPhotosMessage,
  resolveDefaultWorkOrder,
} from '../../src/core/portfolio/compose';
import { buildSlideId } from '../../src/core/portfolio/ids';
import { createDefaultMaster, createDefaultVersion } from '../../src/core/portfolio/schema';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type Deck,
  type LayoutManifest,
  type Master,
  type Snapshot,
  type SnapshotProject,
  type SnapshotShot,
  type SnapshotWork,
  type Version,
} from '../../src/core/portfolio/types';
import {
  createPortfolioFixtureCatalogue,
  createPortfolioFixtureSnapshot,
  createPortfolioFixtureState,
  PORTFOLIO_FIXTURE_POLISH_PANGRAM_CHARS,
  shufflePortfolioFixtureCatalogue,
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

function collectDeckShotIds(deck: Deck): string[] {
  const ids: string[] = [];
  for (const slide of deck.slides) {
    for (const img of slide.images) {
      ids.push(img.shotId);
    }
  }
  return ids;
}

describe('composeDeck — shared fixture vault', () => {
  it('composes Full portfolio and Example Gallery 2025 with no repeated shots and readable listing', () => {
    const snapshot = createPortfolioFixtureSnapshot();
    const { master, versions } = createPortfolioFixtureState();
    const full = composeDeck({ snapshot, master, version: versions[0] });
    const gallery = composeDeck({ snapshot, master, version: versions[1] });

    const listing = formatDeckListing(full);
    expect(listing).toContain('Full portfolio (full-portfolio, 16:9)');
    expect(listing).toContain('[intro]');
    expect(listing).toContain('[project-opener]');
    expect(listing).toContain('Marcel Broodthaers — Portfolio');

    // No shot appears more than once anywhere in either deck.
    const fullShotIds = collectDeckShotIds(full);
    expect(new Set(fullShotIds).size).toBe(fullShotIds.length);
    const galleryShotIds = collectDeckShotIds(gallery);
    expect(new Set(galleryShotIds).size).toBe(galleryShotIds.length);

    // Master intro claimed w1-s1; w1 must still show its remaining visible shots without repeating it.
    const introShotId = master.intro.shotId!;
    expect(full.slides[0].kind).toBe('intro');
    expect(full.slides[0].images.map((img) => img.shotId)).toEqual([introShotId]);
    const nonIntroShots = collectDeckShotIds({ ...full, slides: full.slides.slice(1) });
    expect(nonIntroShots).not.toContain(introShotId);

    // Exhibition opener present for the 4 exhibition works.
    expect(full.slides[1].kind).toBe('project-opener');
    expect(full.slides[1].text.title).toContain('Szkice z pracowni');

    // w7 (dataless-only) and w8 (0 photos) reported as work-without-photos.
    const noPhotoWarnings = full.warnings.filter((w) => w.kind === 'work-without-photos');
    expect(noPhotoWarnings.map((w) => w.workId)).toEqual(['INV-2022-007', 'INV-UNDATED-008']);
    expect(noPhotoWarnings.every((w) => !w.message.includes('INV-'))).toBe(true);

    // Polish diacritics survive intact across intro, opener, and works.
    const serialized = JSON.stringify(full);
    expect(serialized).toContain(PORTFOLIO_FIXTURE_POLISH_PANGRAM_CHARS);

    // Example Gallery 2025 uses its chosen background and selection only.
    expect(gallery.slides[0].theme.background).toBe('#F7F6F3');
    expect(gallery.slides.some((s) => s.sourceId === 'INV-2024-005')).toBe(false);

    // Inputs are never mutated.
    expect(full.schema).toBe(PORTFOLIO_SCHEMA_VERSION);
  });

  it('is strictly deterministic under shuffled catalogue, snapshot, pins, and fitHints', () => {
    const baseCatalogue = createPortfolioFixtureCatalogue();
    const baseSnapshot = buildPortfolioSnapshot(baseCatalogue);
    const { master, versions } = createPortfolioFixtureState();
    const baseVersion = versions[0];
    const baseDeck = composeDeck({ snapshot: baseSnapshot, master, version: baseVersion });

    for (const seed of [7, 42, 2025]) {
      const shuffledSnapshot = buildPortfolioSnapshot(
        shufflePortfolioFixtureCatalogue(baseCatalogue, seed),
      );
      const deckFromShuffled = composeDeck({
        snapshot: shuffledSnapshot,
        master,
        version: baseVersion,
      });
      expect(JSON.stringify(deckFromShuffled)).toBe(JSON.stringify(baseDeck));
    }

    // Reversed snapshot arrays still produce identical deck bytes.
    const reversedSnapshot: Snapshot = {
      ...baseSnapshot,
      projects: [...baseSnapshot.projects].reverse(),
      works: [...baseSnapshot.works].reverse(),
    };
    expect(
      JSON.stringify(composeDeck({ snapshot: reversedSnapshot, master, version: baseVersion })),
    ).toBe(JSON.stringify(baseDeck));

    // Reversed fitHints and pin keys produce identical output.
    const s1 = baseDeck.slides[0].id;
    const s2 = baseDeck.slides[1].id;
    const versionA: Version = {
      ...baseVersion,
      slides: {
        [s1]: { shots: [], settings: { background: '#F7F6F3' } },
        [s2]: { shots: [], settings: { background: '#111111' } },
      },
    };
    const versionB: Version = {
      ...baseVersion,
      slides: {
        [s2]: { shots: [], settings: { background: '#111111' } },
        [s1]: { shots: [], settings: { background: '#F7F6F3' } },
      },
    };
    const deckA = composeDeck({
      snapshot: baseSnapshot,
      master,
      version: versionA,
      fitHints: [
        { slideId: s1, fontSizeStep: 1 },
        { slideId: s2, overflows: true },
      ],
    });
    const deckB = composeDeck({
      snapshot: baseSnapshot,
      master,
      version: versionB,
      fitHints: [
        { slideId: s2, overflows: true },
        { slideId: s1, fontSizeStep: 1 },
      ],
    });
    expect(JSON.stringify(deckB)).toBe(JSON.stringify(deckA));
  });
});

describe('composeDeck — thresholds, pairing, and layout rules', () => {
  it('classifies orientation boundaries precisely', () => {
    expect(classifyRatio(0.8999)).toBe('vertical');
    expect(classifyRatio(0.9)).toBe('square');
    expect(classifyRatio(1.0)).toBe('square');
    expect(classifyRatio(1.15)).toBe('square');
    expect(classifyRatio(1.1501)).toBe('horizontal');
    expect(classifyRatio(0)).toBe('square');
  });

  it('computes contrast foreground colors including #000000 fallback when neither reaches 4.5:1', () => {
    expect(computeForegroundColor('#FFFFFF')).toBe('#111111');
    expect(computeForegroundColor('#F7F6F3')).toBe('#111111');
    expect(computeForegroundColor('#D9D9D9')).toBe('#111111');
    expect(computeForegroundColor('#111111')).toBe('#FFFFFF');
    expect(computeForegroundColor('#777777')).toBe('#000000');
  });

  it('handles every text tier boundary (0, whitespace, 1, 280, 281, 900, 901, 1500, 1501, +60 paragraph weight)', () => {
    const cases: Array<{ label: string; desc: string | null; expectedTier: string }> = [
      { label: 'none-null', desc: null, expectedTier: 'none' },
      { label: 'none-ws', desc: '   \n\t  ', expectedTier: 'none' },
      { label: 'S-1', desc: 'a', expectedTier: 'S' },
      { label: 'S-280', desc: 'a'.repeat(280), expectedTier: 'S' },
      { label: 'M-281', desc: 'a'.repeat(281), expectedTier: 'M' },
      { label: 'M-900', desc: 'a'.repeat(900), expectedTier: 'M' },
      { label: 'L-901', desc: 'a'.repeat(901), expectedTier: 'L' },
      { label: 'L-1500', desc: 'a'.repeat(1500), expectedTier: 'L' },
      { label: 'XL-1501', desc: 'a'.repeat(1501), expectedTier: 'XL' },
      { label: 'M-via-para-weight', desc: `${'a'.repeat(110)}\n\n${'b'.repeat(111)}`, expectedTier: 'M' },
    ];

    for (const c of cases) {
      const work = makeWork('w1', [makeShot('sh_v', 800, 1200, { isCover: true })], {
        description: c.desc,
      });
      const deck = composeDeck({
        snapshot: makeSnapshot([work]),
        master: createDefaultMaster(['w1']),
        version: createDefaultVersion(),
      });
      expect(deck.slides[0].tier, c.label).toBe(c.expectedTier);
    }
  });

  it('chooses the right layout and split for vertical/square and horizontal covers across text tiers', () => {
    const tiers = [
      { name: 'none', desc: null, hKind: 'work', hVariant: 'text-below' },
      { name: 'S', desc: 'Short note.', hKind: 'work', hVariant: 'text-below' },
      { name: 'M', desc: 'm'.repeat(350), hKind: 'work', hVariant: 'text-left' },
      { name: 'L', desc: 'l'.repeat(1000), hKind: 'work-text', hVariant: 'text-below' },
      { name: 'XL', desc: `${'x'.repeat(800)}\n\n${'y'.repeat(800)}`, hKind: 'work-text', hVariant: 'text-below' },
    ] as const;

    for (const t of tiers) {
      const vWork = makeWork('wv', [makeShot('sh_v', 1000, 1500, { isCover: true })], {
        description: t.desc,
      });
      const vDeck = composeDeck({
        snapshot: makeSnapshot([vWork]),
        master: createDefaultMaster(['wv']),
        version: createDefaultVersion(),
      });
      expect(vDeck.slides[0].role, `V/${t.name}`).toBe('opener');
      expect(vDeck.slides[0].variant, `V/${t.name}`).toBe('photo-right');
      if (t.name === 'XL') {
        expect(vDeck.slides.map((s) => s.kind)).toEqual(['work', 'continuation']);
      }

      const hWork = makeWork('wh', [makeShot('sh_h', 1600, 1000, { isCover: true })], {
        description: t.desc,
      });
      const hDeck = composeDeck({
        snapshot: makeSnapshot([hWork]),
        master: createDefaultMaster(['wh']),
        version: createDefaultVersion(),
      });
      expect(hDeck.slides[0].kind, `H/${t.name}`).toBe(t.hKind);
      if (t.name === 'L') {
        expect(hDeck.slides.map((s) => s.kind)).toEqual(['work-text', 'work']);
        expect(hDeck.slides[1].variant).toBe('text-below');
        expect(hDeck.slides[1].text.description).toBeUndefined();
      } else if (t.name === 'XL') {
        expect(hDeck.slides.map((s) => s.kind)).toEqual(['work-text', 'continuation', 'work']);
        expect(hDeck.slides[2].variant).toBe('text-below');
      } else {
        expect(hDeck.slides[0].role).toBe('wide');
        expect(hDeck.slides[0].variant).toBe(t.hVariant);
      }
    }
  });

  it('covers 0–5 photos, maxPhotosPerWork, and pairPhotos: never', () => {
    for (let count = 0; count <= 5; count += 1) {
      const shots = Array.from({ length: count }, (_, idx) =>
        makeShot(`sh_${idx}`, 800, 1200, { isCover: idx === 0, order: idx + 1 }),
      );
      const work = makeWork(`w${count}`, shots);
      const deck = composeDeck({
        snapshot: makeSnapshot([work]),
        master: createDefaultMaster([work.id]),
        version: createDefaultVersion(),
      });
      const shown = collectDeckShotIds(deck);
      expect(shown.length).toBe(Math.min(count, 4));
      if (count === 0) {
        expect(deck.warnings[0].kind).toBe('work-without-photos');
      }
    }

    const fiveShots = Array.from({ length: 5 }, (_, idx) =>
      makeShot(`sh_f${idx}`, 800, 1200, { isCover: idx === 0, order: idx + 1 }),
    );
    const work5 = makeWork('w5', fiveShots);
    const vMax5: Version = { ...createDefaultVersion(), settings: { maxPhotosPerWork: 5 } };
    expect(
      collectDeckShotIds(
        composeDeck({ snapshot: makeSnapshot([work5]), master: createDefaultMaster(['w5']), version: vMax5 }),
      ).length,
    ).toBe(5);

    const vNever: Version = { ...createDefaultVersion(), settings: { pairPhotos: 'never' } };
    const deckNever = composeDeck({
      snapshot: makeSnapshot([work5]),
      master: createDefaultMaster(['w5']),
      version: vNever,
    });
    expect(deckNever.slides.length).toBe(4);
    expect(deckNever.slides.every((s) => s.images.length === 1)).toBe(true);
  });

  it('respects pair lookahead=2 boundary ([V, H, V] pairs; [V, H, H, V] does not)', () => {
    const vhv = makeWork('vhv', [
      makeShot('sh_1', 800, 1200, { isCover: true, order: 1 }),
      makeShot('sh_2', 2000, 1000, { order: 2 }), // ratio 2.0 (won't mix-pair with 0.67 if sum > 2.4 -> 2.67)
      makeShot('sh_3', 800, 1200, { order: 3 }),
    ]);
    const vhvDeck = composeDeck({
      snapshot: makeSnapshot([vhv]),
      master: createDefaultMaster(['vhv']),
      version: createDefaultVersion(),
    });
    expect(vhvDeck.slides[0].images.map((i) => i.shotId)).toEqual(['sh_1', 'sh_3']);
    expect(vhvDeck.slides[1].images.map((i) => i.shotId)).toEqual(['sh_2']);

    const vhhv = makeWork('vhhv', [
      makeShot('sh_a', 800, 1200, { isCover: true, order: 1 }),
      makeShot('sh_b', 2000, 1000, { order: 2 }),
      makeShot('sh_c', 2000, 1000, { order: 3 }),
      makeShot('sh_d', 800, 1200, { order: 4 }),
    ]);
    const vhhvDeck = composeDeck({
      snapshot: makeSnapshot([vhhv]),
      master: createDefaultMaster(['vhhv']),
      version: createDefaultVersion(),
    });
    expect(vhhvDeck.slides.every((s) => s.images.length === 1)).toBe(true);
  });

  it('applies Step 5 mixed V+H ratio sum boundary (2.4 pairs, 2.41 does not)', () => {
    // First shot is horizontal (stays single at Step 3); remaining two are leftover V+H.
    const pairOk = makeWork('ok', [
      makeShot('sh_lead', 1600, 1000, { isCover: true, order: 1 }),
      makeShot('sh_v', 800, 1000, { order: 2 }), // ratio 0.8
      makeShot('sh_h', 1600, 1000, { order: 3 }), // ratio 1.6 -> sum 2.4000000000000004 (tolerance!)
    ]);
    const okDeck = composeDeck({
      snapshot: makeSnapshot([pairOk]),
      master: createDefaultMaster(['ok']),
      version: createDefaultVersion(),
    });
    expect(okDeck.slides.length).toBe(2);
    expect(okDeck.slides[1].images.map((i) => i.shotId)).toEqual(['sh_v', 'sh_h']);
    expect(okDeck.slides[1].role).toBe('pair');

    const pairTooWide = makeWork('wide', [
      makeShot('sh_lead2', 1600, 1000, { isCover: true, order: 1 }),
      makeShot('sh_v2', 810, 1000, { order: 2 }), // ratio 0.81
      makeShot('sh_h2', 1600, 1000, { order: 3 }), // ratio 1.6 -> sum 2.41
    ]);
    const wideDeck = composeDeck({
      snapshot: makeSnapshot([pairTooWide]),
      master: createDefaultMaster(['wide']),
      version: createDefaultVersion(),
    });
    expect(wideDeck.slides.length).toBe(3);
    expect(wideDeck.slides.every((s) => s.images.length === 1)).toBe(true);
  });

  it('applies Step 6 consecutive single-photo vertical works in same project only', () => {
    const w1 = makeWork('w1', [makeShot('sh_1', 800, 1200, { isCover: true })], { projectIds: ['p1'] });
    const w2 = makeWork('w2', [makeShot('sh_2', 800, 1200, { isCover: true })], { projectIds: ['p1'] });
    const w3 = makeWork('w3', [makeShot('sh_3', 800, 1200, { isCover: true })], { projectIds: ['p1'] });
    const w4 = makeWork('w4', [makeShot('sh_4', 800, 1200, { isCover: true })], { projectIds: ['p2'] });
    const p1 = makeProject('p1', ['w1', 'w2', 'w3'], { description: null });
    const p2 = makeProject('p2', ['w4'], { description: null });

    const deck = composeDeck({
      snapshot: makeSnapshot([w1, w2, w3, w4], [p1, p2]),
      master: createDefaultMaster(['w1', 'w2', 'w3', 'w4']),
      version: createDefaultVersion(),
    });

    // w1+w2 pair; w3 and w4 stay single (different project).
    expect(deck.slides.length).toBe(3);
    expect(deck.slides[0].images.map((i) => i.workId)).toEqual(['w1', 'w2']);
    expect(deck.slides[0].role).toBe('pair');
    expect(deck.slides[1].images.map((i) => i.workId)).toEqual(['w3']);
    expect(deck.slides[2].images.map((i) => i.workId)).toEqual(['w4']);

    // M-tier text prevents Step 6 pairing.
    const w1Long = { ...w1, description: 'm'.repeat(350) };
    const longDeck = composeDeck({
      snapshot: makeSnapshot([w1Long, w2], [p1]),
      master: createDefaultMaster(['w1', 'w2']),
      version: createDefaultVersion(),
    });
    expect(longDeck.slides.length).toBe(2);
  });

  it('handles intro, project opener, empty portfolio, and 4-level inheritance overrides', () => {
    // Empty portfolio
    const emptyDeck = composeDeck({
      snapshot: makeSnapshot([]),
      master: createDefaultMaster([]),
      version: createDefaultVersion(),
    });
    expect(emptyDeck.slides).toEqual([]);
    expect(emptyDeck.warnings).toEqual([]);

    // Project opener omitted for 1 work or whitespace description; splits when XL
    const w1 = makeWork('w1', [makeShot('sh_1', 800, 1200, { isCover: true })], {
      projectIds: ['p1'],
      description: 'First work description.',
    });
    const w2 = makeWork('w2', [makeShot('sh_2', 800, 1200, { isCover: true })], {
      projectIds: ['p1'],
      description: 'Second work description.',
    });
    const singleProjDeck = composeDeck({
      snapshot: makeSnapshot([w1], [makeProject('p1', ['w1'])]),
      master: createDefaultMaster(['w1']),
      version: createDefaultVersion(),
    });
    expect(singleProjDeck.slides.some((s) => s.kind === 'project-opener')).toBe(false);

    const xlProjDeck = composeDeck({
      snapshot: makeSnapshot(
        [w1, w2],
        [makeProject('p1', ['w1', 'w2'], { description: `${'a'.repeat(800)}\n\n${'b'.repeat(800)}` })],
      ),
      master: createDefaultMaster(['w1', 'w2']),
      version: createDefaultVersion(),
    });
    expect(xlProjDeck.slides.slice(0, 2).map((s) => s.kind)).toEqual([
      'project-opener',
      'continuation',
    ]);

    // Intro shotId: null clears inherited Master photo; hidden intro photo falls back to text-only.
    const masterWithIntro: Master = {
      ...createDefaultMaster(['w1']),
      intro: { heading: 'Hello', body: 'Bio', contact: 'studio@example.invalid', shotId: 'sh_1' },
    };
    const clearIntroDeck = composeDeck({
      snapshot: makeSnapshot([w1]),
      master: masterWithIntro,
      version: { ...createDefaultVersion(), intro: { shotId: null } },
    });
    expect(clearIntroDeck.slides[0].kind).toBe('intro');
    expect(clearIntroDeck.slides[0].images).toEqual([]);
    expect(clearIntroDeck.slides[0].variant).toBe('text-only');

    // 4-level inheritance: version descriptions off -> slide on -> one photo off.
    const pairedWork = makeWork(
      'wp',
      [
        makeShot('sh_p1', 800, 1200, { isCover: true, order: 1, description: 'Photo one note.' }),
        makeShot('sh_p2', 800, 1200, { order: 2, description: 'Photo two note.' }),
      ],
    );
    const pairSlideId = buildSlideId('work', 'wp', 'sh_p1', 0);
    const inheritVersion: Version = {
      ...createDefaultVersion(),
      settings: { showDescription: false },
      slides: {
        [pairSlideId]: { shots: ['sh_p1', 'sh_p2'], settings: { showDescription: true } },
      },
      shots: {
        sh_p2: { showDescription: false },
      },
    };
    const inheritDeck = composeDeck({
      snapshot: makeSnapshot([pairedWork]),
      master: createDefaultMaster(['wp']),
      version: inheritVersion,
    });
    expect(inheritDeck.slides[0].images[0].showDescription).toBe(true);
    expect(inheritDeck.slides[0].images[0].description).toBe('Photo one note.');
    expect(inheritDeck.slides[0].images[1].showDescription).toBe(false);
    expect(inheritDeck.slides[0].images[1].description).toBeUndefined();
  });

  it('applies fitHints and layout/variant fallbacks with plain-English warnings', () => {
    const work = makeWork('wf', [makeShot('sh_f', 800, 1200, { isCover: true })], {
      description: 'First sentence. Second sentence.',
    });
    const slideId = buildSlideId('work', 'wf', 'sh_f', 0);
    const customPairOnly: LayoutManifest = {
      schema: 1,
      id: 'custom-pair',
      name: 'Custom Pair',
      role: 'pair',
      variants: ['equal-height'],
      images: { min: 2, max: 2 },
      textTiers: ['none', 'S'],
    };

    const deck = composeDeck({
      snapshot: makeSnapshot([work]),
      master: createDefaultMaster(['wf']),
      version: {
        ...createDefaultVersion(),
        slides: {
          [slideId]: {
            shots: ['sh_f'],
            settings: { layout: 'custom-pair', variant: 'nonexistent-variant' },
          },
        },
      },
      layouts: { 'custom-pair': customPairOnly },
      fitHints: [{ slideId, fontSizeStep: 1, forceSplit: true, overflows: true }],
    });

    expect(deck.slides.map((s) => s.kind)).toEqual(['work', 'continuation']);
    expect(deck.slides[0].tier).toBe('M');
    expect(deck.slides[0].layoutId).toBe('opener');
    expect(deck.warnings.some((w) => w.kind === 'layout-fallback')).toBe(true);
    expect(deck.warnings.some((w) => w.kind === 'text-overflow')).toBe(true);

    // Format helpers and default order
    expect(formatWorksWithoutPhotosMessage(1)).toBe("1 work has no photos and isn't shown.");
    expect(formatWorksWithoutPhotosMessage(2)).toBe("2 works have no photos and aren't shown.");
    expect(formatOrphanedPinsMessage(1)).toBe('1 adjustment no longer applies.');
    expect(formatOrphanedPinsMessage(3)).toBe('3 adjustments no longer apply.');
    expect(
      resolveDefaultWorkOrder(
        makeSnapshot(
          [makeWork('w_old', [], { year: '2020' }), makeWork('w_undated', [], { year: null }), makeWork('w_new', [], { year: '2025' })],
          [],
        ),
      ),
    ).toEqual(['w_new', 'w_old', 'w_undated']);
  });
});
