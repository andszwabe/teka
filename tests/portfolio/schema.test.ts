import { describe, expect, it } from 'vitest';
import {
  createDefaultMaster,
  createDefaultVersion,
  isValidHexColor,
  parseMaster,
  parseVersion,
  serializeMaster,
  serializeVersion,
  validateMaster,
  validateVersion,
} from '../../src/core/portfolio/schema';
import type { Master, Version } from '../../src/core/portfolio/types';

describe('portfolio schema validation and unknown-field preservation', () => {
  it('round-trips Master preserving unknown top-level and nested fields while allowing key resets', () => {
    const raw: Record<string, unknown> = {
      schema: 1,
      futureTop: { note: 'keep-me' },
      order: ['INV-1', 'INV-2'],
      excludedShots: ['sh_0000000000000001'],
      intro: {
        heading: 'Marcel Broodthaers',
        body: 'Selected works',
        contact: 'studio@example.org',
        shotId: 'sh_0000000000000002',
        futureIntroField: 'keep-intro',
      },
      settings: {
        pageFormat: '16:9',
        layouts: { opener: 'opener', futureRole: 'custom-role' },
        background: '#F7F6F3',
        showCaption: false,
        futureSetting: 42,
      },
      shotRefs: {
        sh_0000000000000001: {
          documentIds: ['doc:1'],
          pdqHashes: ['0123456789abcdef'.repeat(4)],
          futureRefField: true,
        },
      },
    };

    const parsed = parseMaster(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.readOnly).toBe(false);

    // Reset background and intro.shotId; unknown keys must survive, reset known keys must vanish.
    const next: Master = {
      ...parsed.value,
      intro: { heading: 'Marcel Broodthaers', body: 'Updated', contact: 'studio@example.org' },
      settings: { pageFormat: 'a4-landscape', layouts: { opener: 'opener' } },
    };
    const serialized = serializeMaster(next, parsed.raw);

    expect(serialized.futureTop).toEqual({ note: 'keep-me' });
    expect((serialized.intro as Record<string, unknown>).futureIntroField).toBe('keep-intro');
    expect('shotId' in (serialized.intro as Record<string, unknown>)).toBe(false);
    expect((serialized.settings as Record<string, unknown>).futureSetting).toBe(42);
    expect('background' in (serialized.settings as Record<string, unknown>)).toBe(false);
    expect('showCaption' in (serialized.settings as Record<string, unknown>)).toBe(false);
    expect(
      ((serialized.settings as Record<string, unknown>).layouts as Record<string, unknown>)
        .futureRole,
    ).toBe('custom-role');
    expect(
      ((serialized.shotRefs as Record<string, unknown>).sh_0000000000000001 as Record<string, unknown>)
        .pdqHashes,
    ).toEqual(['0123456789abcdef'.repeat(4)]);
    expect(
      ((serialized.shotRefs as Record<string, unknown>).sh_0000000000000001 as Record<string, unknown>)
        .futureRefField,
    ).toBe(true);
  });

  it('round-trips Version preserving unknown fields across all nested objects', () => {
    const raw: Record<string, unknown> = {
      schema: 1,
      id: 'example-gallery',
      name: 'Example Gallery',
      futureRoot: 'keep',
      selection: { mode: 'chosen', ids: ['INV-1'], futureSel: true },
      order: ['INV-1'],
      hiddenShots: ['sh_0000000000000003'],
      intro: { heading: 'Example Gallery', shotId: null, futureIntro: 'yes' },
      settings: {
        background: '#111111',
        showDescription: false,
        layouts: { wide: 'wide', extraRole: 'future' },
        futureVerSetting: 'abc',
      },
      slides: {
        sl_1111111111111111: {
          shots: ['sh_0000000000000001'],
          settings: {
            layout: 'wide',
            variant: 'full-bleed',
            showDescription: true,
            futureSlideSetting: 9,
          },
          futureSlideMeta: 'pin-note',
        },
      },
      shots: {
        sh_0000000000000001: {
          imageFit: 'cover',
          showTitle: false,
          futureShotSetting: 'keep-shot',
        },
      },
    };

    const parsed = parseVersion(raw, 'example-gallery');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.intro?.shotId).toBeNull();

    // Reset slide showDescription override while keeping unknown keys.
    const next: Version = {
      ...parsed.value,
      slides: {
        sl_1111111111111111: {
          shots: ['sh_0000000000000001'],
          settings: { layout: 'wide', variant: 'full-bleed' },
        },
      },
    };
    const serialized = serializeVersion(next, parsed.raw);
    expect(serialized.futureRoot).toBe('keep');
    expect((serialized.selection as Record<string, unknown>).futureSel).toBe(true);
    expect((serialized.intro as Record<string, unknown>).shotId).toBeNull();
    expect((serialized.intro as Record<string, unknown>).futureIntro).toBe('yes');
    expect((serialized.settings as Record<string, unknown>).futureVerSetting).toBe('abc');
    const slide = (serialized.slides as Record<string, Record<string, unknown>>).sl_1111111111111111;
    expect(slide.futureSlideMeta).toBe('pin-note');
    expect((slide.settings as Record<string, unknown>).futureSlideSetting).toBe(9);
    expect('showDescription' in (slide.settings as Record<string, unknown>)).toBe(false);
    const shot = (serialized.shots as Record<string, Record<string, unknown>>).sh_0000000000000001;
    expect(shot.futureShotSetting).toBe('keep-shot');
  });

  it('validates bad shapes, schema numbers, colors, enums, ranges, and IDs with readable issues', () => {
    expect(validateMaster(null).length).toBeGreaterThan(0);
    expect(validateVersion([]).length).toBeGreaterThan(0);

    for (const badSchema of [0, -1, '1', 1.5, null]) {
      expect(validateMaster({ ...createDefaultMaster(), schema: badSchema })).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'schema' })]),
      );
    }

    expect(isValidHexColor('#FFF')).toBe(true);
    expect(isValidHexColor('#f7f6f3')).toBe(true);
    expect(isValidHexColor('red')).toBe(false);
    expect(isValidHexColor('#12345')).toBe(false);
    expect(isValidHexColor('#FFF; background:url(x)')).toBe(false);

    const badMaster = {
      schema: 1,
      order: [''],
      excludedShots: ['bad\u0000shot'],
      intro: { heading: 123, body: '', contact: '', shotId: '   ' },
      settings: {
        pageFormat: '4:3',
        pairPhotos: 'always',
        maxPhotosPerWork: 0,
        background: 'white',
        textSource: 'file',
        imageFit: 'stretch',
        layouts: { opener: 'BAD SLUG' },
      },
    };
    const masterIssues = validateMaster(badMaster);
    const paths = masterIssues.map((i) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'order[0]',
        'excludedShots[0]',
        'intro.heading',
        'intro.shotId',
        'settings.pageFormat',
        'settings.pairPhotos',
        'settings.maxPhotosPerWork',
        'settings.background',
        'settings.textSource',
        'settings.imageFit',
        'settings.layouts.opener',
      ]),
    );

    for (const badMax of [-1, 1.5, 999]) {
      expect(
        validateMaster({ ...createDefaultMaster(), settings: { maxPhotosPerWork: badMax } }),
      ).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'settings.maxPhotosPerWork' })]));
    }

    const badVersion = {
      ...createDefaultVersion('example', '   '),
      selection: { mode: 'manual', ids: [' ok ', ''] },
    };
    const verIssues = validateVersion(badVersion);
    expect(verIssues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['name', 'selection.mode', 'selection.ids[0]', 'selection.ids[1]']),
    );

    const mismatch = parseVersion(createDefaultVersion('alpha', 'Alpha'), 'beta');
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'id' })]),
      );
    }
  });

  it('enforces allowed inheritance levels while allowing false overrides', () => {
    expect(
      validateMaster({
        ...createDefaultMaster(),
        settings: {
          showTitle: false,
          showDescription: false,
          showCaption: false,
          layout: 'pair',
          variant: 'equal-height',
        },
      }).map((i) => i.path),
    ).toEqual(['settings.layout', 'settings.variant']);

    const badLevelVersion: Record<string, unknown> = {
      ...createDefaultVersion('lvl', 'Levels'),
      settings: {
        showTitle: false,
        showDescription: false,
        showCaption: false,
      },
      slides: {
        sl_aaaaaaaaaaaaaaaa: {
          shots: ['sh_1'],
          settings: {
            showTitle: false,
            showDescription: false,
            showCaption: false,
            pageFormat: 'a4-landscape',
            layouts: { opener: 'opener' },
            pairPhotos: 'never',
            maxPhotosPerWork: 2,
          },
        },
      },
      shots: {
        sh_1: {
          showTitle: false,
          showDescription: false,
          showCaption: false,
          pageFormat: '16:9',
          layouts: { opener: 'opener' },
          pairPhotos: 'auto',
          maxPhotosPerWork: 3,
          background: '#000000',
          layout: 'wide',
          variant: 'text-left',
        },
      },
    };
    const issues = validateVersion(badLevelVersion);
    expect(issues.map((i) => i.path)).toEqual(
      expect.arrayContaining([
        'slides.sl_aaaaaaaaaaaaaaaa.settings.pageFormat',
        'slides.sl_aaaaaaaaaaaaaaaa.settings.layouts',
        'slides.sl_aaaaaaaaaaaaaaaa.settings.pairPhotos',
        'slides.sl_aaaaaaaaaaaaaaaa.settings.maxPhotosPerWork',
        'shots.sh_1.pageFormat',
        'shots.sh_1.layouts',
        'shots.sh_1.pairPhotos',
        'shots.sh_1.maxPhotosPerWork',
        'shots.sh_1.background',
        'shots.sh_1.layout',
        'shots.sh_1.variant',
      ]),
    );
  });

  it('opens newer schemas read-only without rejecting unknown future shapes', () => {
    const futureMaster = parseMaster({
      schema: 2,
      order: ['INV-1'],
      excludedShots: [],
      intro: { heading: 'Marcel Broodthaers', body: '', contact: '' },
      settings: { pageFormat: 'square-future' },
      newSection: { enabled: true },
    });
    expect(futureMaster.ok).toBe(true);
    if (futureMaster.ok) {
      expect(futureMaster.readOnly).toBe(true);
      expect(futureMaster.schema).toBe(2);
      expect(futureMaster.value.order).toEqual(['INV-1']);
    }

    const futureVersion = parseVersion(
      {
        schema: 3,
        id: 'future-v',
        name: 'Future Version',
        selection: { mode: 'dynamic-query', query: 'year>=2020' },
      },
      'future-v',
    );
    expect(futureVersion.ok).toBe(true);
    if (futureVersion.ok) {
      expect(futureVersion.readOnly).toBe(true);
      expect(futureVersion.schema).toBe(3);
      expect(futureVersion.value.id).toBe('future-v');
      expect(futureVersion.value.name).toBe('Future Version');
    }
  });

  it('round-trips SlideAdjustment.anchor preserving unknown keys and rejects malformed anchors', () => {
    const raw: Record<string, unknown> = {
      ...createDefaultVersion('anchor-test', 'Anchor Test'),
      slides: {
        sl_anchor00000001: {
          shots: [],
          settings: { showDescription: true },
          anchor: {
            kind: 'work-text',
            sourceId: 'INV-1',
            pageIndex: 0,
            leadShotId: 'sh_1',
            futureAnchorKey: 'keep-anchor',
          },
        },
      },
    };
    const parsed = parseVersion(raw, 'anchor-test');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.slides.sl_anchor00000001.anchor).toEqual({
      kind: 'work-text',
      sourceId: 'INV-1',
      pageIndex: 0,
      leadShotId: 'sh_1',
    });

    const serialized = serializeVersion(parsed.value, parsed.raw);
    const outSlide = (serialized.slides as Record<string, Record<string, unknown>>)
      .sl_anchor00000001;
    expect((outSlide.anchor as Record<string, unknown>).futureAnchorKey).toBe('keep-anchor');

    const bad = validateVersion({
      ...createDefaultVersion('bad-anchor', 'Bad Anchor'),
      slides: {
        sl_bad: {
          shots: [],
          settings: {},
          anchor: { kind: 'bogus', sourceId: '', pageIndex: -1, leadShotId: '  ' },
        },
      },
    });
    expect(bad.map((i) => i.path)).toEqual(
      expect.arrayContaining([
        'slides.sl_bad.anchor.kind',
        'slides.sl_bad.anchor.sourceId',
        'slides.sl_bad.anchor.pageIndex',
        'slides.sl_bad.anchor.leadShotId',
      ]),
    );
  });
});
