import { describe, expect, it } from 'vitest';
import {
  composeDeck,
  createDefaultMaster,
  createDefaultVersion,
  type Deck,
  type Master,
  type PageFormat,
  type Snapshot,
  type Version,
} from '../../src/core/portfolio';
import {
  FIT_CHECK_MAX_PASSES,
  PAGE_FORMAT_CSS_PX,
  PortfolioImageRegistry,
  evaluateDeckGeometry,
  evaluateSlideGeometry,
  measureOverflowConservative,
  parseSlideGeometrySnapshots,
  runFitCheck,
  type BoxRect,
  type ContainerGeometryBox,
  type ImageGeometryBox,
  type SlideFitMeasurement,
  type SlideGeometrySnapshot,
  type TextGeometryBox,
} from '../../src/electron/portfolio';

function box(left: number, top: number, width: number, height: number): BoxRect {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function makeSnapshotBase(format: PageFormat = '16:9'): SlideGeometrySnapshot {
  const { width, height } = PAGE_FORMAT_CSS_PX[format];
  return {
    slideId: 'sl_test000000000001',
    format,
    slideRect: box(0, 0, width, height),
    clientWidth: width,
    clientHeight: height,
    scrollWidth: width,
    scrollHeight: height,
    images: [],
    textBlocks: [],
    textContainers: [],
  };
}

function makeImg(
  rect: BoxRect,
  overrides: Partial<ImageGeometryBox> = {},
): ImageGeometryBox {
  return {
    index: 0,
    label: 'the photo',
    rect,
    containerRect: null,
    containerClips: false,
    ...overrides,
  };
}

function makeText(
  rect: BoxRect,
  overrides: Partial<TextGeometryBox> = {},
): TextGeometryBox {
  return {
    kind: 'body',
    label: 'body text',
    rect,
    fragmentRects: [rect],
    clientWidth: rect.width,
    clientHeight: rect.height,
    scrollWidth: rect.width,
    scrollHeight: rect.height,
    overflowXClipped: true,
    overflowYClipped: true,
    multiColumn: false,
    lineHeightPx: 14 * 1.4,
    photoIndex: null,
    ...overrides,
  };
}

function makeContainer(
  rect: BoxRect,
  overrides: Partial<ContainerGeometryBox> = {},
): ContainerGeometryBox {
  return {
    kind: 'body',
    label: 'body text',
    rect,
    clientWidth: rect.width,
    clientHeight: rect.height,
    scrollWidth: rect.width,
    scrollHeight: rect.height,
    overflowXClipped: true,
    overflowYClipped: true,
    multiColumn: false,
    ...overrides,
  };
}

function makeWorkSnapshot(overrides: {
  description?: string | null;
  width?: number;
  height?: number;
  title?: string;
} = {}): Snapshot {
  const width = overrides.width ?? 800;
  const height = overrides.height ?? 1100;
  return {
    schema: 1,
    artist: { name: 'Marcel Broodthaers', bio: null, contact: 'studio@example.invalid' },
    projects: [],
    works: [
      {
        id: 'INV-2025-001',
        projectIds: [],
        title: overrides.title ?? 'Quiet Wall Study',
        creators: ['Marcel Broodthaers'],
        year: '2025',
        medium: 'oil on linen',
        dimensions: '100 × 80 cm',
        caption: '2025, oil on linen, 100 × 80 cm',
        description:
          overrides.description === undefined
            ? 'Short studio description from Example Gallery.\n\nSecond paragraph for splitting checks.'
            : overrides.description,
        shots: [
          {
            id: 'sh_0123456789abcdef',
            order: 1,
            isCover: true,
            width,
            height,
            ratio: width / height,
            orientation: width > height ? 'horizontal' : width < height ? 'vertical' : 'square',
            variant: null,
            title: null,
            description: null,
            caption: null,
            imageKey: 'img_0123456789abcdef',
          },
        ],
      },
    ],
  };
}

describe('W3 fit-check geometry evaluation', () => {
  it('passes clean 16:9 and A4 landscape slide snapshots with zero violations', () => {
    for (const format of ['16:9', 'a4-landscape'] as const) {
      const snap = makeSnapshotBase(format);
      const photoRect = format === '16:9' ? box(700, 10, 560, 620) : box(600, 10, 480, 680);
      snap.images.push(makeImg(photoRect, { containerRect: box(photoRect.left, photoRect.top, photoRect.width, photoRect.height + 40) }));
      snap.textBlocks.push(
        makeText(box(24, 65, 500, 60), { kind: 'title', label: 'the title', overflowXClipped: false, overflowYClipped: false }),
        makeText(box(24, 150, 500, 300), { kind: 'body', label: 'body text' }),
        makeText(box(photoRect.left, photoRect.bottom + 9, photoRect.width, 26), {
          kind: 'caption',
          label: 'the photo caption',
          lineHeightPx: 13,
          photoIndex: 0,
        }),
      );
      snap.textContainers.push(
        makeContainer(box(24, 150, 500, 300)),
        makeContainer(box(photoRect.left, photoRect.bottom + 9, photoRect.width, 26), {
          kind: 'caption',
          label: 'the photo caption',
        }),
      );

      expect(evaluateSlideGeometry(snap, format)).toEqual([]);
    }
  });

  it('detects text-image overlap and text-text overlap', () => {
    const snap = makeSnapshotBase('16:9');
    snap.images.push(makeImg(box(500, 100, 400, 400)));
    snap.textBlocks.push(
      makeText(box(100, 120, 460, 120), { kind: 'body', label: 'body text' }),
      makeText(box(100, 210, 300, 40), { kind: 'contact', label: 'contact text' }),
    );

    const violations = evaluateSlideGeometry(snap, '16:9');
    expect(violations).toContainEqual({
      kind: 'text-image-overlap',
      subject: 'body text',
      target: 'the photo',
    });
    expect(violations).toContainEqual({
      kind: 'text-overlap',
      subject: 'body text',
      target: 'contact text',
    });
  });

  it('uses fragmentRects so multi-column text does not report false overlap', () => {
    const snap = makeSnapshotBase('16:9');
    // Union bounding box spans both columns, but actual fragments sit cleanly side by side.
    snap.textBlocks.push(
      makeText(box(40, 100, 800, 200), {
        label: 'body text',
        multiColumn: true,
        fragmentRects: [box(40, 100, 380, 200)],
      }),
      makeText(box(40, 100, 800, 200), {
        label: 'contact text',
        kind: 'contact',
        multiColumn: true,
        fragmentRects: [box(460, 100, 380, 200)],
      }),
    );

    expect(evaluateSlideGeometry(snap, '16:9')).toEqual([]);
  });

  it('detects already-clipped text fragments via visibleFragmentRects without false overlap', () => {
    const snap = makeSnapshotBase('16:9');
    snap.textContainers.push(
      makeContainer(box(24, 150, 400, 200), { scrollHeight: 420 }),
    );
    snap.textBlocks.push(
      makeText(box(24, 150, 400, 420), {
        label: 'body text',
        scrollHeight: 420,
        clientHeight: 420,
        visibleFragmentRects: [box(24, 150, 400, 200)],
      }),
      makeText(box(24, 380, 400, 40), {
        kind: 'contact',
        label: 'contact text',
      }),
    );

    const violations = evaluateSlideGeometry(snap, '16:9');
    expect(violations).toContainEqual({ kind: 'text-overflow', subject: 'body text' });
    expect(violations.some((v) => v.kind === 'text-overlap')).toBe(false);
  });

  it('detects caption width, misplacement, >3-line overflow, and off-page clipping', () => {
    const photo = makeImg(box(600, 100, 400, 400));

    // Wider than photo
    const wider = makeSnapshotBase('16:9');
    wider.images.push(photo);
    wider.textBlocks.push(
      makeText(box(600, 509, 460, 26), { kind: 'caption', label: 'the photo caption', lineHeightPx: 13, photoIndex: 0 }),
    );
    expect(evaluateSlideGeometry(wider, '16:9')).toContainEqual({
      kind: 'caption-width',
      subject: 'the photo caption',
      target: 'the photo',
    });

    // Positioned above the photo
    const above = makeSnapshotBase('16:9');
    above.images.push(photo);
    above.textBlocks.push(
      makeText(box(600, 60, 400, 20), { kind: 'caption', label: 'the photo caption', lineHeightPx: 13, photoIndex: 0 }),
    );
    expect(evaluateSlideGeometry(above, '16:9')).toContainEqual({
      kind: 'caption-misplaced',
      subject: 'the photo caption',
      target: 'the photo',
    });

    // Positioned too far below the photo (> 40px gap)
    const farBelow = makeSnapshotBase('16:9');
    farBelow.images.push(photo);
    farBelow.textBlocks.push(
      makeText(box(600, 560, 400, 20), { kind: 'caption', label: 'the photo caption', lineHeightPx: 13, photoIndex: 0 }),
    );
    expect(evaluateSlideGeometry(farBelow, '16:9')).toContainEqual({
      kind: 'caption-misplaced',
      subject: 'the photo caption',
      target: 'the photo',
    });

    // Exceeds 3 lines (3 * 13 = 39px, scrollHeight = 52px)
    const tooTall = makeSnapshotBase('16:9');
    tooTall.images.push(photo);
    tooTall.textBlocks.push(
      makeText(box(600, 509, 400, 39), {
        kind: 'caption',
        label: 'the photo caption',
        lineHeightPx: 13,
        scrollHeight: 52,
        photoIndex: 0,
      }),
    );
    expect(evaluateSlideGeometry(tooTall, '16:9')).toContainEqual({
      kind: 'caption-overflow',
      subject: 'the photo caption',
    });

    // Clipped off bottom edge of page
    const offPage = makeSnapshotBase('16:9');
    offPage.images.push(makeImg(box(600, 300, 400, 400)));
    offPage.textBlocks.push(
      makeText(box(600, 709, 400, 26), { kind: 'caption', label: 'the photo caption', lineHeightPx: 13, photoIndex: 0 }),
    );
    expect(evaluateSlideGeometry(offPage, '16:9')).toContainEqual({
      kind: 'caption-clipped',
      subject: 'the photo caption',
      target: 'the page',
    });
  });

  it('detects image clipping off-page and outside container, plus overlapping images', () => {
    const snap = makeSnapshotBase('16:9');
    snap.images.push(
      makeImg(box(1000, 50, 350, 300), { index: 0, label: 'the left photo' }),
      makeImg(box(100, 50, 320, 240), {
        index: 1,
        label: 'the right photo',
        containerRect: box(100, 50, 280, 240),
        containerClips: true,
      }),
    );
    const v1 = evaluateSlideGeometry(snap, '16:9');
    expect(v1).toContainEqual({ kind: 'image-clipped', subject: 'the left photo', target: 'the page' });
    expect(v1).toContainEqual({ kind: 'image-clipped', subject: 'the right photo', target: 'its frame' });

    const overlapSnap = makeSnapshotBase('16:9');
    overlapSnap.images.push(
      makeImg(box(100, 100, 400, 300), { index: 0, label: 'the left photo' }),
      makeImg(box(450, 100, 400, 300), { index: 1, label: 'the right photo' }),
    );
    expect(evaluateSlideGeometry(overlapSnap, '16:9')).toContainEqual({
      kind: 'image-overlap',
      subject: 'the left photo',
      target: 'the right photo',
    });
  });

  it('detects page dimension overflow for both 16:9 and A4 landscape', () => {
    const wide16 = makeSnapshotBase('16:9');
    wide16.slideRect = box(0, 0, 1290, 720);
    expect(evaluateSlideGeometry(wide16, '16:9')).toContainEqual({
      kind: 'page-overflow',
      subject: 'the page',
    });

    const tallA4 = makeSnapshotBase('a4-landscape');
    tallA4.slideRect = box(0, 0, 1122, 810);
    expect(evaluateSlideGeometry(tallA4, 'a4-landscape')).toContainEqual({
      kind: 'page-overflow',
      subject: 'the page',
    });
  });

  it('parses raw snapshot payloads safely and evaluates deterministically', () => {
    expect(parseSlideGeometrySnapshots(null)).toEqual([]);
    expect(parseSlideGeometrySnapshots([{ slideId: '' }])).toEqual([]);
    const raw = [makeSnapshotBase('16:9')];
    const parsed = parseSlideGeometrySnapshots(raw);
    expect(evaluateDeckGeometry(parsed, '16:9')).toEqual([
      { slideId: 'sl_test000000000001', violations: [] },
    ]);
  });
});

describe('W3 runFitCheck adaptation loop and floors', () => {
  const imageRegistry = new PortfolioImageRegistry();

  it('shrinks S-tier 16:9 work slide from 14px to 12px and passes in 1 pass', async () => {
    const snapshot = makeWorkSnapshot();
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: { heading: '', body: '', contact: '' },
    };
    const version: Version = {
      ...createDefaultVersion(),
      settings: { pageFormat: '16:9' },
    };

    const seenSizes: number[] = [];
    const result = await runFitCheck({
      snapshot,
      master,
      version,
      mode: 'export',
      fontMode: 'none',
      resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
      measureFit: (html, deck: Deck): SlideFitMeasurement[] => {
        const match = /--slide-body-size:(\d+)px/.exec(html);
        const px = match ? Number(match[1]) : 14;
        seenSizes.push(px);
        if (px > 12) {
          return [{ slideId: deck.slides[0].id, violations: [{ kind: 'text-overflow', subject: 'body text' }] }];
        }
        return [];
      },
    });

    expect(seenSizes).toEqual([14, 12]);
    expect(result.passes).toBe(1);
    expect(result.violations).toEqual([]);
    expect(result.rendered.slides[0].bodySizePx).toBe(12);
    expect(result.fontSizeSteps[result.deck.slides[0].id]).toBe(1);
    expect(result.fitHints).toEqual([{ slideId: result.deck.slides[0].id, fontSizeStep: 1 }]);
  });

  it('shrinks A4 landscape work slide from 13px to 12px floor and passes in 1 pass', async () => {
    const snapshot = makeWorkSnapshot();
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: { heading: '', body: '', contact: '' },
    };
    const version: Version = {
      ...createDefaultVersion(),
      settings: { pageFormat: 'a4-landscape' },
    };

    const seenSizes: number[] = [];
    const result = await runFitCheck({
      snapshot,
      master,
      version,
      mode: 'export',
      fontMode: 'none',
      resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
      measureFit: (html, deck): SlideFitMeasurement[] => {
        const match = /--slide-body-size:(\d+)px/.exec(html);
        const px = match ? Number(match[1]) : 13;
        seenSizes.push(px);
        if (px > 12) {
          return [{ slideId: deck.slides[0].id, violations: [{ kind: 'text-overflow', subject: 'body text' }] }];
        }
        return [];
      },
    });

    expect(seenSizes).toEqual([13, 12]);
    expect(result.passes).toBe(1);
    expect(result.violations).toEqual([]);
    expect(result.rendered.slides[0].bodySizePx).toBe(12);
  });

  it('shrinks intro slide 13px -> 12px -> 11px floor in 2 passes without splitting (16:9 and A4)', async () => {
    const snapshot = makeWorkSnapshot();
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: {
        heading: 'Marcel Broodthaers',
        body: 'First paragraph of introduction.\n\nSecond paragraph of introduction.',
        contact: 'studio@example.invalid',
        shotId: 'sh_0123456789abcdef',
      },
    };

    for (const format of ['16:9', 'a4-landscape'] as const) {
      const version: Version = {
        ...createDefaultVersion(),
        selection: { mode: 'chosen', ids: [] },
        settings: { pageFormat: format },
      };
      const seenSizes: number[] = [];
      const result = await runFitCheck({
        snapshot,
        master,
        version,
        mode: 'export',
        fontMode: 'none',
        resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
        measureFit: (html, deck): SlideFitMeasurement[] => {
          const match = /--slide-body-size:(\d+)px/.exec(html);
          const px = match ? Number(match[1]) : 13;
          seenSizes.push(px);
          if (px > 11) {
            return [{ slideId: deck.slides[0].id, violations: [{ kind: 'text-overflow', subject: 'body text' }] }];
          }
          return [];
        },
      });

      expect(seenSizes).toEqual([13, 12, 11]);
      expect(result.passes).toBe(2);
      expect(result.deck.slides.some((s) => s.kind === 'continuation')).toBe(false);
      expect(result.rendered.slides[0].bodySizePx).toBe(11);
      expect(result.violations).toEqual([]);
    }
  });

  it('stops at floor and emits deterministic plain-English warning naming page and conflict', async () => {
    const snapshot = makeWorkSnapshot({ title: 'Monochrome Study', description: 'UnbrokenSingleToken' });
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: { heading: '', body: '', contact: '' },
    };
    const version: Version = {
      ...createDefaultVersion(),
      settings: { pageFormat: '16:9' },
    };

    const runOnce = () =>
      runFitCheck({
        snapshot,
        master,
        version,
        mode: 'export',
        fontMode: 'none',
        resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
        measureFit: (_html, deck): SlideFitMeasurement[] => [
          {
            slideId: deck.slides[1].id,
            violations: [
              { kind: 'text-overflow', subject: 'body text' },
              { kind: 'text-image-overlap', subject: 'body text', target: 'the photo' },
            ],
          },
        ],
      });

    const first = await runOnce();
    const second = await runOnce();

    expect(first.passes).toBeLessThanOrEqual(FIT_CHECK_MAX_PASSES);
    expect(first.rendered.slides[1].bodySizePx).toBe(12);
    const warning = first.rendered.warnings.find((w) => w.kind === 'text-overflow');
    expect(warning?.message).toBe(
      'Page 2 (Monochrome Study): body text still overflows its column at the minimum text size (12px); body text overlaps the photo. Shorten the text or adjust the page layout.',
    );
    expect(first.rendered.warnings).toEqual(second.rendered.warnings);
    expect(first.fitHints).toEqual(second.fitHints);
  });

  it('does not waste adaptation passes on non-text geometry defects like caption-width or image-clipped', async () => {
    const snapshot = makeWorkSnapshot({ description: null });
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: { heading: '', body: '', contact: '' },
    };
    const version: Version = {
      ...createDefaultVersion(),
      settings: { pageFormat: '16:9' },
    };

    let calls = 0;
    const result = await runFitCheck({
      snapshot,
      master,
      version,
      mode: 'export',
      fontMode: 'none',
      resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
      measureFit: (_html, deck): SlideFitMeasurement[] => {
        calls += 1;
        return [
          {
            slideId: deck.slides[0].id,
            violations: [
              { kind: 'caption-width', subject: 'the photo caption', target: 'the photo' },
              { kind: 'image-clipped', subject: 'the photo', target: 'the page' },
            ],
          },
        ];
      },
    });

    expect(calls).toBe(1);
    expect(result.passes).toBe(0);
    const warning = result.rendered.warnings.find((w) => w.kind === 'text-overflow');
    expect(warning?.message).toContain('Page 1');
    expect(warning?.message).toContain('the photo caption is wider than the photo');
    expect(warning?.message).toContain('the photo is clipped at the edge of the page');
  });

  it('merges initialFitHints and preserves conservative fallback for opener intro/photo-only', async () => {
    const snapshot = makeWorkSnapshot();
    const master: Master = {
      ...createDefaultMaster(['INV-2025-001']),
      intro: { heading: 'Marcel Broodthaers', body: 'Intro text', contact: 'studio@example.invalid' },
    };
    const version = createDefaultVersion();
    const baseDeck = composeDeck({ snapshot, master, version });
    const introId = baseDeck.slides[0].id;

    const result = await runFitCheck({
      snapshot,
      master,
      version,
      mode: 'export',
      fontMode: 'none',
      initialFitHints: [
        { slideId: introId, fontSizeStep: 1 },
        { slideId: introId, fontSizeStep: 2 },
      ],
      resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
      measureFit: () => [],
    });

    expect(result.fontSizeSteps[introId]).toBe(2);
    expect(result.passes).toBe(0);

    // Conservative fallback flags over-budget opener:intro and opener:photo-only slides.
    const introDeck: Deck = {
      ...baseDeck,
      slides: [
        {
          ...baseDeck.slides[0],
          role: 'opener',
          variant: 'intro',
          text: { title: 'Intro', description: 'a'.repeat(2700) },
        },
        {
          ...baseDeck.slides[0],
          id: 'sl_photo_only',
          role: 'opener',
          variant: 'photo-only',
          text: { title: 'Title', description: 'b'.repeat(400) },
        },
      ],
    };
    expect(measureOverflowConservative(introDeck)).toEqual([introId, 'sl_photo_only']);
  });
});
