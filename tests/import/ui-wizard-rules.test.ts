import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countryForCity } from '../../src/core/geo/gazetteer';
import {
  addHostGallery,
  applyCitySuggestion,
  applyDerivedCountry,
  canAdvanceEvent,
  deriveYear,
  editCity,
  editCountry,
  editEventName,
  fairEventName,
  formatCopyButtonLabel,
  formatCopyOriginalsButtonLabel,
  formatCountsLine,
  formatOutliersLine,
  formatResumeNotice,
  hostGalleriesVisible,
  isStudioImportName,
  notInVaultYetSentence,
  setEventKind,
  setOpeningDate,
  setVenue,
  sourceNeverModifiedSentence,
  studioImportName,
  visibleHostGalleries,
  type EventDraft,
} from '../../src/shared/import-wizard-rules';

function eventDraft(overrides: Partial<EventDraft> = {}): EventDraft {
  return {
    kind: 'gallery',
    eventName: '',
    eventNameDirty: false,
    openingDate: '2026-11-14',
    closingDate: '',
    venue: '',
    hostGalleries: [],
    curator: [],
    exhibitionTextAuthor: [],
    photographer: '',
    city: '',
    country: '',
    credit: '',
    ...overrides,
  };
}

describe('import wizard rules', () => {
  it('says "Resumed" only for an import that was really resumed', () => {
    const counts = { shotCount: 5, classifiedCount: 3, inVaultCount: 0, remainingCount: 5 };
    expect(formatResumeNotice({ ...counts, resumed: false })).toBeNull();
    expect(formatResumeNotice({ ...counts, resumed: false, classifiedCount: 5 })).toBeNull();

    expect(formatResumeNotice({ ...counts, resumed: true })).toBe(
      'Resumed — 3 of 5 shots classified',
    );
    expect(formatResumeNotice({ ...counts, resumed: true, classifiedCount: 5 })).toBe(
      'Resumed — all 5 shots classified',
    );
    expect(
      formatResumeNotice({ ...counts, resumed: true, inVaultCount: 4, remainingCount: 1 }),
    ).toBe('Resumed — 4 in your vault · 1 shot left');
  });

  it('prefills a Fair title from the venue and the year of the opening date', () => {
    const draft = setEventKind(
      eventDraft({ venue: 'Galeria Repassage', openingDate: '2026-11-14' }),
      'fair',
    );
    expect(deriveYear(draft.openingDate)).toBe('2026');
    expect(draft.eventName).toBe('Galeria Repassage 2026');

    // The title follows the venue while it is untouched …
    const moved = setVenue(draft, 'Galeria Nova');
    expect(moved.eventName).toBe('Galeria Nova 2026');

    // … and stops the moment the artist types in it.
    const typed = editEventName(moved, 'My own fair title');
    const retitled = setVenue(typed, 'Another venue');
    expect(retitled.eventName).toBe('My own fair title');

    // Clearing it returns to the derived title.
    expect(editEventName(retitled, '').eventName).toBe('Another venue 2026');
  });

  it('does not append a year the venue already carries', () => {
    expect(fairEventName('Art Basel 2026', '2026')).toBe('Art Basel 2026');
    expect(fairEventName('Frieze', '2026')).toBe('Frieze 2026');
  });

  it('requires a venue before a Fair can proceed, and a title for other kinds', () => {
    const fair = setEventKind(eventDraft({ openingDate: '2026-11-14' }), 'fair');
    expect(canAdvanceEvent(fair)).toBe(false);
    expect(canAdvanceEvent(setVenue(fair, 'Galeria Repassage'))).toBe(true);

    const gallery = eventDraft({ eventName: 'Open Field' });
    expect(canAdvanceEvent(gallery)).toBe(true);
    expect(canAdvanceEvent({ ...gallery, eventName: '' })).toBe(false);
    // An unknown opening date does not hold the import up.
    expect(canAdvanceEvent({ ...gallery, openingDate: '' })).toBe(true);
    expect(canAdvanceEvent({ ...setVenue(fair, 'Example Gallery'), openingDate: '' })).toBe(true);

    // The year chip is derived from the opening date.
    expect(deriveYear(setOpeningDate(gallery, '2027-01-02').openingDate)).toBe('2027');
  });

  it('renders host galleries only for a Fair and keeps a typed value across kind switches', () => {
    let draft = setEventKind(eventDraft(), 'fair');
    expect(hostGalleriesVisible(draft.kind)).toBe(true);
    draft = addHostGallery(draft, 'Galeria Repassage');
    expect(visibleHostGalleries(draft)).toEqual(['Galeria Repassage']);

    draft = setEventKind(draft, 'gallery');
    expect(hostGalleriesVisible(draft.kind)).toBe(false);
    expect(visibleHostGalleries(draft)).toEqual([]);
    expect(draft.hostGalleries).toEqual(['Galeria Repassage']);

    draft = setEventKind(draft, 'fair');
    expect(visibleHostGalleries(draft)).toEqual(['Galeria Repassage']);
  });

  it('shapes the studio import name', () => {
    expect(studioImportName('2026-12-02', 1)).toBe('studio-2026-12-02-01');
    expect(studioImportName('2026-12-02', 12)).toBe('studio-2026-12-02-12');
    expect(isStudioImportName('studio-2026-12-02-01')).toBe(true);
    expect(isStudioImportName('studio-2026-12-02-1')).toBe(false);
    expect(isStudioImportName('Repassage')).toBe(false);
  });

  it('states the counts and outliers lines the source screen prints', () => {
    expect(formatCountsLine(8, 4)).toBe('8 images · 4 shots');
    expect(formatCountsLine(1, 1)).toBe('1 image · 1 shot');
    expect(formatOutliersLine(2)).toBe('2 files look unrelated to the rest — see why');
    expect(formatOutliersLine(1)).toBe('1 file looks unrelated to the rest — see why');
  });

  it('says copy on the copy button and keeps the never-modified promise', () => {
    expect(formatCopyButtonLabel(8)).toBe('Copy 8 images and continue');
    expect(formatCopyButtonLabel(1)).toBe('Copy 1 image and continue');
    expect(formatCopyOriginalsButtonLabel(1)).toBe('Copy 1 camera original and continue');
    expect(sourceNeverModifiedSentence('/home/k/Downloads/OPEN-FIELD.zip')).toBe(
      '/home/k/Downloads/OPEN-FIELD.zip is never modified.',
    );
  });

  it('says on every step before the last that the photos are not in the vault yet', () => {
    for (const step of ['copy', 'awaiting-edits', 'classify', 'describe'] as const) {
      expect(notInVaultYetSentence(step)).toContain('Your photos are not in the vault yet.');
      expect(notInVaultYetSentence(step)).toContain('“Add to vault”');
    }
    // A resumed import with some shots already added must not claim that nothing is there.
    expect(notInVaultYetSentence('describe', 1)).toContain(
      '1 shot is in your vault; the rest are not yet.',
    );
    expect(notInVaultYetSentence('describe', 3)).toContain('3 shots are in your vault');
  });

  it('derives Country from City without clobbering manual Country edits', () => {
    const initial = eventDraft();
    const typedWarsaw = editCity(initial, 'Warsaw');
    const derivedPoland = applyDerivedCountry(
      typedWarsaw,
      'Warsaw',
      countryForCity('Warsaw').countryName,
    );
    expect(derivedPoland.country).toBe('Poland');
    expect(derivedPoland.countryDirty).toBeFalsy();

    // Manual override sets countryDirty and blocks subsequent City derivations.
    const manualCountry = editCountry(derivedPoland, 'Polska');
    expect(manualCountry.countryDirty).toBe(true);
    const movedToBerlin = editCity(manualCountry, 'Berlin');
    const afterBerlinLookup = applyDerivedCountry(
      movedToBerlin,
      'Berlin',
      countryForCity('Berlin').countryName,
    );
    expect(afterBerlinLookup.country).toBe('Polska');

    // Clearing City preserves a manually edited Country.
    expect(editCity(afterBerlinLookup, '').country).toBe('Polska');

    // Clearing Country resets countryDirty so City derivation resumes.
    const clearedCountry = editCountry(afterBerlinLookup, '');
    expect(clearedCountry.countryDirty).toBe(false);
    const derivedGermany = applyDerivedCountry(
      editCity(clearedCountry, 'Berlin'),
      'Berlin',
      countryForCity('Berlin').countryName,
    );
    expect(derivedGermany.country).toBe('Germany');

    // Stale async lookup for an older City string is ignored.
    const staleIgnored = applyDerivedCountry(derivedGermany, 'War', 'Poland');
    expect(staleIgnored.country).toBe('Germany');

    // Clearing City clears an auto-derived Country when not dirty.
    expect(editCity(derivedGermany, '').country).toBe('');

    // Selecting a City suggestion sets both when not dirty, and keeps manual Country when dirty.
    const fromSuggestion = applyCitySuggestion(eventDraft(), 'Warsaw', 'Poland');
    expect(fromSuggestion.city).toBe('Warsaw');
    expect(fromSuggestion.country).toBe('Poland');

    const manual = editCountry(eventDraft(), 'Polska');
    const suggestionWithManual = applyCitySuggestion(manual, 'Berlin', 'Germany');
    expect(suggestionWithManual.city).toBe('Berlin');
    expect(suggestionWithManual.country).toBe('Polska');
  });
});

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface StepContextModule {
  StepContext: React.FC<{
    branch: 'event' | 'studio';
    initialName: string;
    initialContext: null;
    defaults: {
      artistName: string;
      displayName: string;
      city: string;
      country: string;
      creditTemplate: string;
      untitledWord: string;
      defaultMedium: string;
      defaultCopyright: string;
    };
    onNext: (payload: unknown) => void;
    busy: boolean;
    error: string | null;
  }>;
}

describe('StepContext SSR smoke', () => {
  let server: ViteDevServer;
  let mod: StepContextModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    mod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as StepContextModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('renders city combobox and country input in event branch without window', () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.StepContext, {
        branch: 'event',
        initialName: '',
        initialContext: null,
        defaults: {
          artistName: 'Katarzyna Kobro',
          displayName: 'TEKA',
          city: 'Warsaw',
          country: 'Poland',
          creditTemplate: '{artist}',
          untitledWord: 'untitled',
          defaultMedium: '',
          defaultCopyright: '',
        },
        onNext: () => undefined,
        busy: false,
        error: null,
      }),
    );

    expect(html).toContain('data-testid="import-city-input"');
    expect(html).toContain('data-testid="import-country-input"');
    expect(html).toContain('value="Warsaw"');
    expect(html).toContain('value="Poland"');
  });
});
