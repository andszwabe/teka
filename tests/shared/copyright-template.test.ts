import { describe, expect, it } from 'vitest';
import { resolveCopyrightTemplate } from '../../src/shared/credit';

describe('resolveCopyrightTemplate (D-140)', () => {
  it('renders the artist name and the artwork creation year', () => {
    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        artworkYear: '2023',
      }),
    ).toBe('© Katarzyna Kobro, 2023');
  });

  it('never stamps a 2023 artwork imported in 2026 with the import year', () => {
    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        artworkYear: '2023',
        eventYear: '2024',
        exifYear: '2025',
        currentYear: 2026,
      }),
    ).toBe('© Katarzyna Kobro, 2023');
  });

  it('falls through artwork → event opening → EXIF capture → current year', () => {
    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        eventYear: '2021-05-01',
        exifYear: '2022-07-09',
        currentYear: 2026,
      }),
    ).toBe('© Katarzyna Kobro, 2021');

    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        exifYear: '2022-07-09',
        currentYear: 2026,
      }),
    ).toBe('© Katarzyna Kobro, 2022');

    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        currentYear: 2026,
      }),
    ).toBe('© Katarzyna Kobro, 2026');
  });

  it('uses the EXIF capture year before falling back to today', () => {
    expect(
      resolveCopyrightTemplate('© {artist}, {year}', {
        artistName: 'Katarzyna Kobro',
        exifYear: '2019-11-02',
        currentYear: 2026,
      }),
    ).toBe('© Katarzyna Kobro, 2019');
  });

  it('leaves a template without placeholders exactly as typed', () => {
    expect(resolveCopyrightTemplate('© Katarzyna Kobro')).toBe('© Katarzyna Kobro');
    expect(resolveCopyrightTemplate('  © Studio, all rights reserved  ')).toBe(
      '  © Studio, all rights reserved  ',
    );
    expect(resolveCopyrightTemplate('')).toBe('');
    expect(resolveCopyrightTemplate(null)).toBe('');
  });

  it('renders a template with only {year}', () => {
    expect(
      resolveCopyrightTemplate('© {year}', {
        artworkYear: '2023',
        currentYear: 2026,
      }),
    ).toBe('© 2023');
  });
});
