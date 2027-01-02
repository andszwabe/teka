import { describe, expect, it } from 'vitest';
import {
  ALLOWED_SETTING_LEVELS,
  assertSettingAllowedAtLevel,
  filterSnapshotVisibleShots,
  filterVisibleShotIds,
  filterVisibleShots,
  isSettingAllowedAtLevel,
  isShotVisible,
  isWorkSelected,
  resetMasterSetting,
  resetShotSetting,
  resetSlideSetting,
  resetVersionSetting,
  resolveIntro,
  resolveMasterOrder,
  resolveMasterSettings,
  resolveSettings,
  resolveShotSettings,
  resolveShotVisibility,
  resolveSlideSettings,
  resolveVersionOrder,
  resolveVersionSelection,
  resolveVersionSettings,
  resolveVersionWorks,
  setMasterSetting,
  setShotSetting,
  setSlideSetting,
  setVersionSetting,
  unwrapResolvedSettings,
  type ResolvedSlideSettings,
  type SettingKey,
  type SettingLevel,
} from '../../src/core/portfolio/resolve';
import { PortfolioSchemaError, createDefaultMaster, createDefaultVersion } from '../../src/core/portfolio/schema';
import type {
  Master,
  ResolvedValue,
  SlideId,
  ShotId,
  Snapshot,
  Version,
} from '../../src/core/portfolio/types';

const ALL_LEVELS: readonly SettingLevel[] = ['master', 'version', 'slide', 'shot'];

interface MatrixCase {
  key: Exclude<SettingKey, 'layouts'>;
  defaultValue: unknown;
  allowed: readonly SettingLevel[];
  values: Readonly<Record<SettingLevel, unknown>>;
  read: (resolved: ResolvedSlideSettings) => ResolvedValue<unknown>;
  buildPatch: (value: unknown) => Record<string, unknown>;
}

const SETTING_MATRIX: readonly MatrixCase[] = [
  {
    key: 'pageFormat',
    defaultValue: '16:9',
    allowed: ['master', 'version'],
    values: {
      master: 'a4-landscape',
      version: '16:9',
      slide: 'a4-landscape',
      shot: 'a4-landscape',
    },
    read: (r) => r.pageFormat,
    buildPatch: (value) => ({ pageFormat: value }),
  },
  {
    key: 'layouts.opener',
    defaultValue: 'opener',
    allowed: ['master', 'version'],
    values: {
      master: 'custom-opener-m',
      version: 'custom-opener-v',
      slide: 'custom-opener-s',
      shot: 'custom-opener-p',
    },
    read: (r) => r.layouts.opener,
    buildPatch: (value) => ({ layouts: { opener: value } }),
  },
  {
    key: 'layouts.pair',
    defaultValue: 'pair',
    allowed: ['master', 'version'],
    values: {
      master: 'custom-pair-m',
      version: 'custom-pair-v',
      slide: 'custom-pair-s',
      shot: 'custom-pair-p',
    },
    read: (r) => r.layouts.pair,
    buildPatch: (value) => ({ layouts: { pair: value } }),
  },
  {
    key: 'layouts.wide',
    defaultValue: 'wide',
    allowed: ['master', 'version'],
    values: {
      master: 'custom-wide-m',
      version: 'custom-wide-v',
      slide: 'custom-wide-s',
      shot: 'custom-wide-p',
    },
    read: (r) => r.layouts.wide,
    buildPatch: (value) => ({ layouts: { wide: value } }),
  },
  {
    key: 'pairPhotos',
    defaultValue: 'auto',
    allowed: ['master', 'version'],
    values: {
      master: 'never',
      version: 'auto',
      slide: 'never',
      shot: 'never',
    },
    read: (r) => r.pairPhotos,
    buildPatch: (value) => ({ pairPhotos: value }),
  },
  {
    key: 'maxPhotosPerWork',
    defaultValue: 8,
    allowed: ['master', 'version'],
    values: {
      master: 2,
      version: 6,
      slide: 1,
      shot: 9,
    },
    read: (r) => r.maxPhotosPerWork,
    buildPatch: (value) => ({ maxPhotosPerWork: value }),
  },
  {
    key: 'background',
    defaultValue: '#FFFFFF',
    allowed: ['master', 'version', 'slide'],
    values: {
      master: '#F7F6F3',
      version: '#D9D9D9',
      slide: '#111111',
      shot: '#00FF00',
    },
    read: (r) => r.background,
    buildPatch: (value) => ({ background: value }),
  },
  {
    key: 'layout',
    defaultValue: 'auto',
    allowed: ['slide'],
    values: {
      master: 'wide',
      version: 'pair',
      slide: 'opener',
      shot: 'wide',
    },
    read: (r) => r.layout,
    buildPatch: (value) => ({ layout: value }),
  },
  {
    key: 'variant',
    defaultValue: 'auto',
    allowed: ['slide'],
    values: {
      master: 'text-only',
      version: 'text-left',
      slide: 'full-bleed',
      shot: 'captions-below',
    },
    read: (r) => r.variant,
    buildPatch: (value) => ({ variant: value }),
  },
  {
    key: 'showTitle',
    defaultValue: true,
    allowed: ['master', 'version', 'slide', 'shot'],
    values: {
      master: false,
      version: true,
      slide: false,
      shot: true,
    },
    read: (r) => r.showTitle,
    buildPatch: (value) => ({ showTitle: value }),
  },
  {
    key: 'showDescription',
    defaultValue: true,
    allowed: ['master', 'version', 'slide', 'shot'],
    values: {
      master: false,
      version: true,
      slide: false,
      shot: true,
    },
    read: (r) => r.showDescription,
    buildPatch: (value) => ({ showDescription: value }),
  },
  {
    key: 'showCaption',
    defaultValue: true,
    allowed: ['master', 'version', 'slide', 'shot'],
    values: {
      master: false,
      version: true,
      slide: false,
      shot: true,
    },
    read: (r) => r.showCaption,
    buildPatch: (value) => ({ showCaption: value }),
  },
  {
    key: 'textSource',
    defaultValue: 'auto',
    allowed: ['master', 'version', 'slide', 'shot'],
    values: {
      master: 'artwork',
      version: 'photo',
      slide: 'artwork',
      shot: 'photo',
    },
    read: (r) => r.textSource,
    buildPatch: (value) => ({ textSource: value }),
  },
  {
    key: 'imageFit',
    defaultValue: 'contain',
    allowed: ['master', 'version', 'slide', 'shot'],
    values: {
      master: 'cover',
      version: 'contain',
      slide: 'cover',
      shot: 'contain',
    },
    read: (r) => r.imageFit,
    buildPatch: (value) => ({ imageFit: value }),
  },
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe('settings inheritance matrix', () => {
  it('matches ALLOWED_SETTING_LEVELS for every setting in the plan table', () => {
    for (const entry of SETTING_MATRIX) {
      expect(ALLOWED_SETTING_LEVELS[entry.key]).toEqual(entry.allowed);
      for (const level of ALL_LEVELS) {
        expect(isSettingAllowedAtLevel(entry.key, level)).toBe(entry.allowed.includes(level));
      }
    }
  });

  it.each(SETTING_MATRIX)(
    'resolves "$key" across default -> master -> version -> slide -> shot and enforces allowed levels',
    (entry) => {
      // Built-in default
      expect(entry.read(resolveSettings({}))).toEqual({
        value: entry.defaultValue,
        source: 'default',
      });

      // Each level in isolation
      for (const level of ALL_LEVELS) {
        const input = { [level]: entry.buildPatch(entry.values[level]) };
        const resolved = entry.read(resolveSettings(input as Parameters<typeof resolveSettings>[0]));
        if (entry.allowed.includes(level)) {
          expect(resolved).toEqual({ value: entry.values[level], source: level });
        } else {
          expect(resolved).toEqual({ value: entry.defaultValue, source: 'default' });
        }
      }

      // Full stack precedence: walk prefixes of allowed levels
      for (let i = 0; i < entry.allowed.length; i += 1) {
        const input: Record<string, unknown> = {};
        for (let j = 0; j <= i; j += 1) {
          const lvl = entry.allowed[j];
          input[lvl] = entry.buildPatch(entry.values[lvl]);
        }
        // Also inject disallowed levels to guarantee they never win
        for (const lvl of ALL_LEVELS) {
          if (!entry.allowed.includes(lvl)) {
            input[lvl] = entry.buildPatch(entry.values[lvl]);
          }
        }
        const winner = entry.allowed[i];
        expect(entry.read(resolveSettings(input as Parameters<typeof resolveSettings>[0]))).toEqual({
          value: entry.values[winner],
          source: winner,
        });
      }
    },
  );

  it('rejects disallowed levels in set and reset helpers with PortfolioSchemaError', () => {
    const master = createDefaultMaster();
    const version = createDefaultVersion('example-gallery', 'Example Gallery');
    const slideId: SlideId = 'sl_0000000000000001';
    const shotId: ShotId = 'sh_0000000000000001';

    for (const entry of SETTING_MATRIX) {
      for (const level of ALL_LEVELS) {
        if (entry.allowed.includes(level)) continue;
        expect(() => assertSettingAllowedAtLevel(entry.key, level)).toThrow(PortfolioSchemaError);

        if (level === 'master') {
          expect(() => resetMasterSetting(master, entry.key)).toThrow(PortfolioSchemaError);
          expect(() =>
            setMasterSetting(master, entry.key as never, entry.values[level] as never),
          ).toThrow(PortfolioSchemaError);
        } else if (level === 'version') {
          expect(() => resetVersionSetting(version, entry.key)).toThrow(PortfolioSchemaError);
          expect(() =>
            setVersionSetting(version, entry.key as never, entry.values[level] as never),
          ).toThrow(PortfolioSchemaError);
        } else if (level === 'slide') {
          expect(() => resetSlideSetting(version, slideId, entry.key)).toThrow(PortfolioSchemaError);
          expect(() =>
            setSlideSetting(version, slideId, entry.key as never, entry.values[level] as never),
          ).toThrow(PortfolioSchemaError);
        } else {
          expect(() => resetShotSetting(version, shotId, entry.key)).toThrow(PortfolioSchemaError);
          expect(() =>
            setShotSetting(version, shotId, entry.key as never, entry.values[level] as never),
          ).toThrow(PortfolioSchemaError);
        }
      }
    }
  });

  it('resolves role layouts independently across Master and Version', () => {
    const master: Master = {
      ...createDefaultMaster(),
      settings: {
        layouts: { opener: 'master-opener', pair: 'master-pair' },
      },
    };
    const version: Version = {
      ...createDefaultVersion('example-gallery', 'Example Gallery'),
      settings: {
        layouts: { pair: 'version-pair' },
      },
    };

    const resolved = resolveVersionSettings(master, version);
    expect(resolved.layouts).toEqual({
      opener: { value: 'master-opener', source: 'master' },
      pair: { value: 'version-pair', source: 'version' },
      wide: { value: 'wide', source: 'default' },
    });
  });

  it.each(['showTitle', 'showDescription', 'showCaption'] as const)(
    'explicit false overrides true at every level and true re-enables below false for %s',
    (key) => {
      // Master false -> inherits everywhere as false
      expect(resolveSettings({ master: { [key]: false } })[key]).toEqual({
        value: false,
        source: 'master',
      });

      // Version false overrides Master true
      expect(
        resolveSettings({
          master: { [key]: true },
          version: { [key]: false },
        })[key],
      ).toEqual({ value: false, source: 'version' });

      // Slide true overrides Version false
      expect(
        resolveSettings({
          master: { [key]: true },
          version: { [key]: false },
          slide: { [key]: true },
        })[key],
      ).toEqual({ value: true, source: 'slide' });

      // Shot false overrides Slide true
      expect(
        resolveSettings({
          master: { [key]: true },
          version: { [key]: false },
          slide: { [key]: true },
          shot: { [key]: false },
        })[key],
      ).toEqual({ value: false, source: 'shot' });

      // Explicit undefined inherits parent false
      expect(
        resolveSettings({
          version: { [key]: false },
          slide: { [key]: undefined },
          shot: { [key]: undefined },
        })[key],
      ).toEqual({ value: false, source: 'version' });
    },
  );

  it('resets keys only at target level, preserves pins, cleans empty containers, and never mutates frozen inputs', () => {
    const slideId: SlideId = 'sl_aaaaaaaaaaaaaaaa';
    const shotId: ShotId = 'sh_bbbbbbbbbbbbbbbb';

    const master = deepFreeze<Master>({
      ...createDefaultMaster(['W-1']),
      settings: {
        background: '#F7F6F3',
        showDescription: false,
        layouts: { opener: 'master-opener', wide: 'master-wide' },
      },
    });
    const version = deepFreeze<Version>({
      ...createDefaultVersion('example-gallery', 'Example Gallery'),
      settings: {
        background: '#D9D9D9',
        showDescription: true,
        layouts: { wide: 'version-wide' },
      },
      slides: {
        [slideId]: {
          shots: [shotId],
          settings: {
            background: '#111111',
            showDescription: false,
            layout: 'wide',
            variant: 'full-bleed',
          },
        },
      },
      shots: {
        [shotId]: {
          showDescription: true,
        },
      },
    });

    // Reset Shot -> falls back to Slide false, deletes empty shots[shotId]
    const afterShotReset = resetShotSetting(version, shotId, 'showDescription');
    expect(shotId in afterShotReset.shots).toBe(false);
    expect(resolveShotSettings(master, afterShotReset, slideId, shotId).showDescription).toEqual({
      value: false,
      source: 'slide',
    });

    // Reset Slide -> falls back to Version true, keeps pin shots & other slide overrides
    const afterSlideReset = resetSlideSetting(afterShotReset, slideId, 'showDescription');
    expect(afterSlideReset.slides[slideId].shots).toEqual([shotId]);
    expect(afterSlideReset.slides[slideId].settings.layout).toBe('wide');
    expect('showDescription' in afterSlideReset.slides[slideId].settings).toBe(false);
    expect(resolveSlideSettings(master, afterSlideReset, slideId).showDescription).toEqual({
      value: true,
      source: 'version',
    });

    // Reset Version showDescription -> falls back to Master false
    const afterVersionReset = resetVersionSetting(afterSlideReset, 'showDescription');
    expect('showDescription' in afterVersionReset.settings).toBe(false);
    expect(resolveVersionSettings(master, afterVersionReset).showDescription).toEqual({
      value: false,
      source: 'master',
    });

    // Reset Version layouts.wide -> falls back to Master wide and removes empty settings.layouts
    const afterRoleReset = resetVersionSetting(afterVersionReset, 'layouts.wide');
    expect('layouts' in afterRoleReset.settings).toBe(false);
    expect(resolveVersionSettings(master, afterRoleReset).layouts.wide).toEqual({
      value: 'master-wide',
      source: 'master',
    });

    // Reset Master showDescription -> falls back to built-in default true
    const afterMasterReset = resetMasterSetting(master, 'showDescription');
    expect('showDescription' in afterMasterReset.settings).toBe(false);
    expect(resolveMasterSettings(afterMasterReset).showDescription).toEqual({
      value: true,
      source: 'default',
    });

    // Reset absent slide/shot is a clean no-op clone
    const missingSlide = resetSlideSetting(version, 'sl_missing', 'background');
    expect('sl_missing' in missingSlide.slides).toBe(false);
    const missingShot = resetShotSetting(version, 'sh_missing', 'imageFit');
    expect('sh_missing' in missingShot.shots).toBe(false);

    // Original frozen inputs remain untouched
    expect(version.shots[shotId]?.showDescription).toBe(true);
    expect(version.slides[slideId]?.settings.showDescription).toBe(false);
    expect(master.settings.showDescription).toBe(false);

    // setSlideSetting preserves existing pin shots; initializes fallbackShots for new slide
    const updatedSlide = setSlideSetting(version, slideId, 'imageFit', 'cover');
    expect(updatedSlide.slides[slideId].shots).toEqual([shotId]);
    expect(updatedSlide.slides[slideId].settings.imageFit).toBe('cover');

    const createdSlide = setSlideSetting(version, 'sl_new', 'variant', 'text-left', ['sh_new']);
    expect(createdSlide.slides.sl_new).toEqual({
      shots: ['sh_new'],
      settings: { variant: 'text-left' },
    });

    // M6: creating a new slide without shots or a text anchor throws PortfolioSchemaError.
    expect(() => setSlideSetting(version, 'sl_empty', 'background', '#111111')).toThrow(
      PortfolioSchemaError,
    );
    expect(() => setSlideSetting(version, 'sl_empty', 'background', '#111111', [])).toThrow(
      PortfolioSchemaError,
    );
    expect(() =>
      setSlideSetting(version, 'sl_work_no_shot', 'background', '#111111', {
        shots: [],
        anchor: { kind: 'work', sourceId: 'W-1' },
      }),
    ).toThrow(PortfolioSchemaError);

    // M6: text slide with anchor is allowed with empty shots.
    const textSlide = setSlideSetting(version, 'sl_text', 'background', '#F7F6F3', {
      shots: [],
      anchor: { kind: 'work-text', sourceId: 'W-1', pageIndex: 0, leadShotId: 'sh_1' },
    });
    expect(textSlide.slides.sl_text).toEqual({
      shots: [],
      settings: { background: '#F7F6F3' },
      anchor: { kind: 'work-text', sourceId: 'W-1', pageIndex: 0, leadShotId: 'sh_1' },
    });

    const unwrapped = unwrapResolvedSettings(resolveShotSettings(master, version, slideId, shotId));
    expect(unwrapped).toEqual({
      pageFormat: '16:9',
      layouts: { opener: 'master-opener', pair: 'pair', wide: 'version-wide' },
      pairPhotos: 'auto',
      maxPhotosPerWork: 8,
      background: '#111111',
      theme: 'classic',
      accent: 'none',
      layout: 'wide',
      variant: 'full-bleed',
      showTitle: true,
      showDescription: true,
      showCaption: true,
      textSource: 'auto',
      imageFit: 'contain',
    });
  });

  it('supports setting layouts object immutably and clearing empty layouts on master/version', () => {
    const master = deepFreeze(createDefaultMaster());
    const withLayouts = setMasterSetting(master, 'layouts', { opener: 'o1', wide: 'w1' });
    expect(withLayouts.settings.layouts).toEqual({ opener: 'o1', wide: 'w1' });

    const withRole = setMasterSetting(withLayouts, 'layouts.pair', 'p1');
    expect(withRole.settings.layouts).toEqual({ opener: 'o1', wide: 'w1', pair: 'p1' });

    const cleared = resetMasterSetting(withRole, 'layouts');
    expect('layouts' in cleared.settings).toBe(false);
    expect(master.settings.layouts).toBeUndefined();
  });

  it('resolves intro overrides including empty string and null shotId clearing', () => {
    const masterIntro = {
      heading: 'Marcel Broodthaers',
      body: 'Default bio',
      contact: 'studio@example.org',
      shotId: 'sh_intro_master',
    };

    expect(resolveIntro(masterIntro)).toEqual({
      heading: { value: 'Marcel Broodthaers', source: 'master' },
      body: { value: 'Default bio', source: 'master' },
      contact: { value: 'studio@example.org', source: 'master' },
      shotId: { value: 'sh_intro_master', source: 'master' },
    });

    expect(resolveIntro({ heading: 'Marcel Broodthaers', body: '', contact: '' })).toMatchObject({
      shotId: { value: undefined, source: 'default' },
    });

    expect(
      resolveIntro(masterIntro, {
        body: '',
        shotId: null,
      }),
    ).toEqual({
      heading: { value: 'Marcel Broodthaers', source: 'master' },
      body: { value: '', source: 'version' },
      contact: { value: 'studio@example.org', source: 'master' },
      shotId: { value: undefined, source: 'version' },
    });

    expect(
      resolveIntro(masterIntro, {
        heading: 'Example Gallery',
        shotId: 'sh_intro_version',
      }),
    ).toEqual({
      heading: { value: 'Example Gallery', source: 'version' },
      body: { value: 'Default bio', source: 'master' },
      contact: { value: 'studio@example.org', source: 'master' },
      shotId: { value: 'sh_intro_version', source: 'version' },
    });
  });
});

describe('version selection, order fallback, and shot visibility', () => {
  it('resolves Master order against available works stably', () => {
    expect(resolveMasterOrder(['W2', 'W1', 'W2', 'W3'])).toEqual(['W2', 'W1', 'W3']);
    expect(resolveMasterOrder(['W2', 'W1', 'W3'], ['W3', 'W4', 'W1', 'W4', 'W5'])).toEqual([
      'W1',
      'W3',
      'W4',
      'W5',
    ]);
  });

  it('handles follow and chosen selection modes strictly', () => {
    const masterOrder = ['W1', 'W2', 'W3', 'W4'];
    const masterSet = new Set(masterOrder);

    // follow excludes ids; new works appear automatically; unknown exclusions ignored
    const followSel = { mode: 'follow' as const, ids: ['W2', 'W99'] };
    expect(resolveVersionSelection(masterOrder, followSel)).toEqual(['W1', 'W3', 'W4']);
    expect(isWorkSelected('W1', followSel, masterSet)).toBe(true);
    expect(isWorkSelected('W2', followSel, masterSet)).toBe(false);
    expect(isWorkSelected('W5', followSel, masterSet)).toBe(false);

    // chosen includes only ids that are in Master, in Master order
    const chosenSel = { mode: 'chosen' as const, ids: ['W3', 'W1', 'W3', 'W99'] };
    expect(resolveVersionSelection(masterOrder, chosenSel)).toEqual(['W1', 'W3']);
    expect(isWorkSelected('W1', chosenSel, masterSet)).toBe(true);
    expect(isWorkSelected('W2', chosenSel, masterSet)).toBe(false);
    expect(isWorkSelected('W99', chosenSel, masterSet)).toBe(false);
  });

  it.each([
    {
      name: 'absent version order follows Master order',
      master: ['A', 'B', 'C'],
      versionOrder: undefined,
      expected: ['A', 'B', 'C'],
    },
    {
      name: 'empty version order falls back to Master order',
      master: ['A', 'B', 'C'],
      versionOrder: [],
      expected: ['A', 'B', 'C'],
    },
    {
      name: 'single new work inserts right after its Master predecessor',
      master: ['A', 'B', 'NEW', 'C'],
      versionOrder: ['C', 'B', 'A'],
      expected: ['C', 'B', 'NEW', 'A'],
    },
    {
      name: 'consecutive new works preserve Master order after predecessor',
      master: ['A', 'B', 'N1', 'N2', 'C'],
      versionOrder: ['C', 'A', 'B'],
      expected: ['C', 'A', 'B', 'N1', 'N2'],
    },
    {
      name: 'new works at front of Master insert at index 0 in Master order',
      master: ['N1', 'N2', 'A', 'B'],
      versionOrder: ['B', 'A'],
      expected: ['N1', 'N2', 'B', 'A'],
    },
    {
      name: 'stale and duplicate IDs in version order are dropped stably',
      master: ['A', 'B', 'C'],
      versionOrder: ['STALE', 'C', 'A', 'C', 'GONE'],
      expected: ['C', 'A', 'B'],
    },
  ])('resolveVersionOrder: $name', ({ master, versionOrder, expected }) => {
    const frozenMaster = Object.freeze([...master]);
    const frozenVersion = versionOrder ? Object.freeze([...versionOrder]) : undefined;
    expect(resolveVersionOrder(frozenMaster, frozenVersion)).toEqual(expected);
  });

  it('composes effective Master order, selection, and version order without mutating inputs', () => {
    const masterOrder = Object.freeze(['A', 'B', 'C', 'D']);
    const available = Object.freeze(['A', 'B', 'C', 'D', 'E']);
    const version = deepFreeze({
      selection: { mode: 'follow' as const, ids: ['B'] },
      order: ['D', 'B', 'A'],
    });
    // Selected: A, C, D, E -> D, A then C after A, E after D
    expect(resolveVersionWorks(masterOrder, version, available)).toEqual(['D', 'E', 'A', 'C']);
  });

  it('enforces Master exclusion everywhere and Version hiding only in that version', () => {
    const masterExcluded = Object.freeze(['S2']);
    const versionAHidden = Object.freeze(['S3']);
    const versionBHidden = Object.freeze([]);
    const shots = Object.freeze([
      { id: 'S1' },
      { id: 'S2' },
      { id: 'S3' },
      { id: 'S4' },
    ]);

    expect(resolveShotVisibility('S1', masterExcluded, versionAHidden)).toEqual({
      visible: true,
      status: 'visible',
      source: 'default',
    });
    expect(resolveShotVisibility('S2', masterExcluded, versionAHidden)).toEqual({
      visible: false,
      status: 'excluded-by-master',
      source: 'master',
    });
    expect(resolveShotVisibility('S3', masterExcluded, versionAHidden)).toEqual({
      visible: false,
      status: 'hidden-in-version',
      source: 'version',
    });
    expect(resolveShotVisibility('S3', masterExcluded, versionBHidden)).toEqual({
      visible: true,
      status: 'visible',
      source: 'default',
    });

    expect(isShotVisible('S2', masterExcluded, versionBHidden)).toBe(false);
    expect(isShotVisible('S3', masterExcluded, versionAHidden)).toBe(false);
    expect(isShotVisible('S3', masterExcluded, versionBHidden)).toBe(true);

    expect(filterVisibleShots(shots, masterExcluded, versionAHidden).map((s) => s.id)).toEqual([
      'S1',
      'S4',
    ]);
    expect(filterVisibleShots(shots, masterExcluded, versionBHidden).map((s) => s.id)).toEqual([
      'S1',
      'S3',
      'S4',
    ]);
    expect(filterVisibleShotIds(['S1', 'S2', 'S3', 'S4'], masterExcluded, versionAHidden)).toEqual([
      'S1',
      'S4',
    ]);
  });

  it('filters Master-excluded and Version-hidden shots from a Snapshot without mutating it', () => {
    const makeShot = (id: ShotId) => ({
      id,
      order: null,
      isCover: false,
      width: 100,
      height: 100,
      ratio: 1,
      orientation: 'square' as const,
      variant: null,
      title: null,
      description: null,
      caption: null,
      imageKey: `img_${id}`,
    });
    const snapshot: Snapshot = deepFreeze({
      schema: 1,
      artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
      projects: [],
      works: [
        {
          id: 'W1',
          projectIds: [],
          title: 'Work 1',
          creators: ['Marcel Broodthaers'],
          year: '1968',
          medium: null,
          dimensions: null,
          caption: null,
          description: null,
          shots: [makeShot('sh_1'), makeShot('sh_2'), makeShot('sh_3'), makeShot('sh_4')],
        },
        {
          id: 'W2',
          projectIds: [],
          title: 'Work 2',
          creators: ['Marcel Broodthaers'],
          year: '1969',
          medium: null,
          dimensions: null,
          caption: null,
          description: null,
          shots: [makeShot('sh_5')],
        },
      ],
    });

    expect(filterSnapshotVisibleShots(snapshot, [], [])).toBe(snapshot);

    const filtered = filterSnapshotVisibleShots(snapshot, ['sh_2'], ['sh_3']);
    expect(filtered.works[0].shots.map((s) => s.id)).toEqual(['sh_1', 'sh_4']);
    expect(filtered.works[1].shots.map((s) => s.id)).toEqual(['sh_5']);
    // Input snapshot remains intact.
    expect(snapshot.works[0].shots.map((s) => s.id)).toEqual(['sh_1', 'sh_2', 'sh_3', 'sh_4']);
  });
});
