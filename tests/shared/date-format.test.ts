import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCalendarMonthGrid,
  buildIsoDate,
  DATE_FORMAT_OPTIONS,
  DEFAULT_DATE_FORMAT_PREFERENCE,
  detectSystemDateFormat,
  EXPLICIT_DATE_FORMATS,
  formatEventDateRange,
  formatIsoDate,
  formatIsoDateTime,
  getActiveDateFormat,
  getActiveResolvedDateFormat,
  getActiveSystemLocale,
  getDateFormatPlaceholder,
  isValidCalendarDate,
  normalizeDateFormatPreference,
  normalizePosixLocale,
  parseDateInput,
  parseIsoDateParts,
  resetActiveDateFormatForTests,
  resolveDateFormat,
  setActiveDateFormat,
  setActiveSystemLocale,
  shiftCalendarMonth,
  subscribeDateFormat,
  type DateFormatPreference,
  type ExplicitDateFormat,
} from '../../src/shared/date-format';

describe('date-format', () => {
  afterEach(() => {
    resetActiveDateFormatForTests();
  });

  describe('constants and preference normalization', () => {
    it('defines expected default preference, explicit formats, and options', () => {
      expect(DEFAULT_DATE_FORMAT_PREFERENCE).toBe('system');
      expect(EXPLICIT_DATE_FORMATS).toEqual([
        'DD-MM-YYYY',
        'DD.MM.YYYY',
        'DD/MM/YYYY',
        'MM/DD/YYYY',
        'YYYY-MM-DD',
      ]);

      const optionValues = DATE_FORMAT_OPTIONS.map((option) => option.value);
      expect(optionValues).toContain('system');
      for (const fmt of EXPLICIT_DATE_FORMATS) {
        expect(optionValues).toContain(fmt);
      }
      for (const option of DATE_FORMAT_OPTIONS) {
        expect(option.label.trim().length).toBeGreaterThan(0);
      }
    });

    it('normalizes valid preferences and falls back to system for unknown values', () => {
      const valid: DateFormatPreference[] = ['system', ...EXPLICIT_DATE_FORMATS];
      for (const pref of valid) {
        expect(normalizeDateFormatPreference(pref)).toBe(pref);
      }

      expect(normalizeDateFormatPreference('')).toBe('system');
      expect(normalizeDateFormatPreference('unknown')).toBe('system');
      expect(normalizeDateFormatPreference('YYYY/MM/DD')).toBe('system');
      expect(normalizeDateFormatPreference(null)).toBe('system');
      expect(normalizeDateFormatPreference(undefined)).toBe('system');
    });
  });

  describe('calendar date helpers', () => {
    it('validates calendar dates including leap years', () => {
      expect(isValidCalendarDate(2026, 12, 4)).toBe(true);
      expect(isValidCalendarDate(2024, 2, 29)).toBe(true);
      expect(isValidCalendarDate(2000, 2, 29)).toBe(true);
      expect(isValidCalendarDate(2026, 1, 31)).toBe(true);
      expect(isValidCalendarDate(2026, 4, 30)).toBe(true);

      expect(isValidCalendarDate(2025, 2, 29)).toBe(false);
      expect(isValidCalendarDate(1900, 2, 29)).toBe(false);
      expect(isValidCalendarDate(2026, 2, 31)).toBe(false);
      expect(isValidCalendarDate(2026, 4, 31)).toBe(false);
      expect(isValidCalendarDate(2026, 0, 10)).toBe(false);
      expect(isValidCalendarDate(2026, 13, 1)).toBe(false);
      expect(isValidCalendarDate(2026, 12, 0)).toBe(false);
      expect(isValidCalendarDate(2026, 12, 32)).toBe(false);
      expect(isValidCalendarDate(Number.NaN, 12, 4)).toBe(false);
    });

    it('parses and builds ISO date parts', () => {
      expect(parseIsoDateParts('2026-12-04')).toEqual({ year: 2026, month: 12, day: 4 });
      expect(parseIsoDateParts('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });

      expect(parseIsoDateParts('2025-02-29')).toBeNull();
      expect(parseIsoDateParts('2026-00-10')).toBeNull();
      expect(parseIsoDateParts('2026-12-32')).toBeNull();
      expect(parseIsoDateParts('04-12-2026')).toBeNull();
      expect(parseIsoDateParts('')).toBeNull();

      expect(buildIsoDate(2026, 12, 4)).toBe('2026-12-04');
      expect(buildIsoDate(2024, 2, 9)).toBe('2024-02-09');
    });
  });

  describe('formatIsoDate and parseDateInput', () => {
    it('round-trips 2026-12-04 across all 5 explicit formats', () => {
      const cases: Array<[ExplicitDateFormat, string]> = [
        ['DD-MM-YYYY', '04-12-2026'],
        ['DD.MM.YYYY', '04.12.2026'],
        ['DD/MM/YYYY', '04/12/2026'],
        ['MM/DD/YYYY', '12/04/2026'],
        ['YYYY-MM-DD', '2026-12-04'],
      ];

      for (const [format, expected] of cases) {
        const formatted = formatIsoDate('2026-12-04', format);
        expect(formatted).toBe(expected);
        expect(parseDateInput(formatted, format)).toEqual({ ok: true, iso: '2026-12-04' });
      }
    });

    it('round-trips 23.11.2024 and 23/11/2024 in their formats and accepts 2024-11-23 in every format', () => {
      expect(parseDateInput('23.11.2024', 'DD.MM.YYYY')).toEqual({ ok: true, iso: '2024-11-23' });
      expect(formatIsoDate('2024-11-23', 'DD.MM.YYYY')).toBe('23.11.2024');

      expect(parseDateInput('23/11/2024', 'DD/MM/YYYY')).toEqual({ ok: true, iso: '2024-11-23' });
      expect(formatIsoDate('2024-11-23', 'DD/MM/YYYY')).toBe('23/11/2024');

      for (const format of EXPLICIT_DATE_FORMATS) {
        expect(parseDateInput('2024-11-23', format)).toEqual({ ok: true, iso: '2024-11-23' });
      }
    });

    it('returns empty string when formatting empty or invalid ISO dates', () => {
      expect(formatIsoDate('', 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDate(null, 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDate(undefined, 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDate('not-a-date', 'DD-MM-YYYY')).toBe('');
    });

    it('accepts flexible separators, compact 8-digit input, and pasted ISO under any format', () => {
      expect(parseDateInput('04/12/2026', 'DD-MM-YYYY')).toEqual({ ok: true, iso: '2026-12-04' });
      expect(parseDateInput('04.12.2026', 'DD-MM-YYYY')).toEqual({ ok: true, iso: '2026-12-04' });

      expect(parseDateInput('04122026', 'DD-MM-YYYY')).toEqual({ ok: true, iso: '2026-12-04' });
      expect(parseDateInput('04122026', 'DD.MM.YYYY')).toEqual({ ok: true, iso: '2026-12-04' });
      expect(parseDateInput('04122026', 'DD/MM/YYYY')).toEqual({ ok: true, iso: '2026-12-04' });
      expect(parseDateInput('12042026', 'MM/DD/YYYY')).toEqual({ ok: true, iso: '2026-12-04' });
      expect(parseDateInput('20261204', 'YYYY-MM-DD')).toEqual({ ok: true, iso: '2026-12-04' });

      for (const format of EXPLICIT_DATE_FORMATS) {
        expect(parseDateInput('2026-12-04', format)).toEqual({ ok: true, iso: '2026-12-04' });
      }
    });

    it('clears empty string input', () => {
      expect(parseDateInput('', 'DD-MM-YYYY')).toEqual({ ok: true, iso: '' });
      expect(parseDateInput('   ', 'DD-MM-YYYY')).toEqual({ ok: true, iso: '' });
    });

    it('rejects invalid dates and accepts leap day 29-02-2024', () => {
      const invalidCases: Array<[string, ExplicitDateFormat]> = [
        ['31-02-2026', 'DD-MM-YYYY'],
        ['29-02-2025', 'DD-MM-YYYY'],
        ['13/04/2026', 'MM/DD/YYYY'],
        ['04-12-26', 'DD-MM-YYYY'],
        ['not-a-date', 'DD-MM-YYYY'],
        ['2026-00-10', 'YYYY-MM-DD'],
        ['2026-12-32', 'YYYY-MM-DD'],
      ];

      for (const [input, format] of invalidCases) {
        expect(parseDateInput(input, format)).toEqual({
          ok: false,
          error: expect.any(String),
        });
      }

      expect(parseDateInput('29-02-2024', 'DD-MM-YYYY')).toEqual({
        ok: true,
        iso: '2024-02-29',
      });
    });
  });

  describe('system locale detection, resolution, and placeholders', () => {
    it('normalizes POSIX locale strings and ignores C and POSIX', () => {
      expect(normalizePosixLocale('de_CH.utf8')).toBe('de-CH');
      expect(normalizePosixLocale('en_GB.UTF-8')).toBe('en-GB');
      expect(normalizePosixLocale('pl_PL')).toBe('pl-PL');
      expect(normalizePosixLocale('C')).toBeNull();
      expect(normalizePosixLocale('POSIX')).toBeNull();
      expect(normalizePosixLocale('C.UTF-8')).toBeNull();
      expect(normalizePosixLocale('de_DE.UTF-8@euro')).toBe('de-DE');
      expect(normalizePosixLocale('sr_RS@latin')).toBe('sr-RS');
      expect(normalizePosixLocale('')).toBeNull();
      expect(normalizePosixLocale(null)).toBeNull();
    });

    it('detects system date format from explicit locales', () => {
      expect(detectSystemDateFormat('de-CH')).toBe('DD.MM.YYYY');
      expect(detectSystemDateFormat('en-GB')).toBe('DD/MM/YYYY');
      expect(detectSystemDateFormat('en-US')).toBe('MM/DD/YYYY');
      expect(detectSystemDateFormat('pl-PL')).toBe('DD.MM.YYYY');
      expect(detectSystemDateFormat('sv-SE')).toBe('YYYY-MM-DD');
    });

    it('resolves explicit formats directly and delegates system to OS locale then Intl default', () => {
      expect(resolveDateFormat('DD-MM-YYYY', 'en-US')).toBe('DD-MM-YYYY');
      expect(resolveDateFormat('DD.MM.YYYY', 'en-US')).toBe('DD.MM.YYYY');
      expect(resolveDateFormat('DD/MM/YYYY', 'en-US')).toBe('DD/MM/YYYY');
      expect(resolveDateFormat('MM/DD/YYYY', 'pl-PL')).toBe('MM/DD/YYYY');
      expect(resolveDateFormat('YYYY-MM-DD', 'en-GB')).toBe('YYYY-MM-DD');

      expect(resolveDateFormat('system', 'de-CH')).toBe('DD.MM.YYYY');
      expect(resolveDateFormat('system', 'en-GB')).toBe('DD/MM/YYYY');
      expect(resolveDateFormat('system', 'pl-PL')).toBe('DD.MM.YYYY');
      expect(resolveDateFormat('system', 'en-US')).toBe('MM/DD/YYYY');
      expect(resolveDateFormat('system', 'C')).toBe(detectSystemDateFormat());
      expect(EXPLICIT_DATE_FORMATS).toContain(resolveDateFormat('system'));
    });

    it('returns non-empty placeholders matching each date format', () => {
      expect(getDateFormatPlaceholder('DD-MM-YYYY')).toMatch(/^dd-mm-yyyy$/i);
      expect(getDateFormatPlaceholder('DD.MM.YYYY')).toMatch(/^dd\.mm\.yyyy$/i);
      expect(getDateFormatPlaceholder('DD/MM/YYYY')).toMatch(/^dd\/mm\/yyyy$/i);
      expect(getDateFormatPlaceholder('MM/DD/YYYY')).toMatch(/^mm\/dd\/yyyy$/i);
      expect(getDateFormatPlaceholder('YYYY-MM-DD')).toMatch(/^yyyy-mm-dd$/i);
      expect(getDateFormatPlaceholder('system').trim().length).toBeGreaterThan(0);
    });
  });

  describe('formatIsoDateTime and formatEventDateRange', () => {
    it('formats ISO timestamps with chosen date format and HH:MM', () => {
      expect(formatIsoDateTime('2026-12-04T14:35:00', 'DD-MM-YYYY')).toBe('04-12-2026 14:35');
      expect(formatIsoDateTime('2026-12-04T14:35:00', 'DD.MM.YYYY')).toBe('04.12.2026 14:35');
      expect(formatIsoDateTime('2026-12-04T14:35:00', 'DD/MM/YYYY')).toBe('04/12/2026 14:35');
      expect(formatIsoDateTime('2026-12-04T14:35:00', 'MM/DD/YYYY')).toBe('12/04/2026 14:35');
      expect(formatIsoDateTime('2026-12-04T14:35:00', 'YYYY-MM-DD')).toBe('2026-12-04 14:35');

      expect(formatIsoDateTime('', 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDateTime(null, 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDateTime(undefined, 'DD-MM-YYYY')).toBe('');
      expect(formatIsoDateTime('not-a-timestamp', 'DD-MM-YYYY')).toBe('');
    });

    it('formats event date ranges for open+close, open-only, close-only, and empty', () => {
      expect(formatEventDateRange('2026-12-04', '2026-12-20', 'DD-MM-YYYY')).toBe(
        '04-12-2026 – 20-12-2026',
      );
      expect(formatEventDateRange('2026-12-04', null, 'DD-MM-YYYY')).toBe('Opens 04-12-2026');
      expect(formatEventDateRange(null, '2026-12-20', 'DD-MM-YYYY')).toBe('Closes 20-12-2026');
      expect(formatEventDateRange('', '', 'DD-MM-YYYY')).toBe('');
      expect(formatEventDateRange(null, undefined, 'DD-MM-YYYY')).toBe('');
    });
  });

  describe('calendar month grid and month shifting', () => {
    it('builds a 42-cell Monday-first grid for December 2026', () => {
      const cells = buildCalendarMonthGrid(2026, 12);
      expect(cells).toHaveLength(42);
      expect(cells[0]?.iso).toBe('2026-11-30');
      expect(cells[0]?.inMonth).toBe(false);

      for (const cell of cells) {
        expect(parseIsoDateParts(cell.iso)).not.toBeNull();
      }

      const inMonthCells = cells.filter((cell) => cell.inMonth);
      expect(inMonthCells).toHaveLength(31);
      expect(inMonthCells[0]?.iso).toBe('2026-12-01');
      expect(inMonthCells[30]?.iso).toBe('2026-12-31');

      expect(cells[41]?.iso).toBe('2027-01-10');
      expect(cells[41]?.inMonth).toBe(false);
    });

    it('shifts calendar months across year boundaries', () => {
      expect(shiftCalendarMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
      expect(shiftCalendarMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
      expect(shiftCalendarMonth(2026, 6, 1)).toEqual({ year: 2026, month: 7 });
      expect(shiftCalendarMonth(2026, 6, -1)).toEqual({ year: 2026, month: 5 });
    });
  });

  describe('reactive preference store', () => {
    it('notifies subscribers on changes, normalizes unknown values, and resets cleanly', () => {
      expect(getActiveDateFormat()).toBe('system');

      const listener = vi.fn();
      const unsubscribe = subscribeDateFormat(listener);

      setActiveDateFormat('DD.MM.YYYY');
      expect(getActiveDateFormat()).toBe('DD.MM.YYYY');
      expect(listener).toHaveBeenCalledTimes(1);

      setActiveDateFormat('invalid-format' as DateFormatPreference);
      expect(getActiveDateFormat()).toBe('system');
      expect(listener).toHaveBeenCalledTimes(2);

      unsubscribe();
      setActiveDateFormat('MM/DD/YYYY');
      expect(getActiveDateFormat()).toBe('MM/DD/YYYY');
      expect(listener).toHaveBeenCalledTimes(2);

      resetActiveDateFormatForTests();
      expect(getActiveDateFormat()).toBe('system');
      expect(getActiveSystemLocale()).toBeNull();
    });

    it('notifies subscribers when OS locale arrives and never lets a late locale override an explicit preference', () => {
      expect(getActiveDateFormat()).toBe('system');
      expect(getActiveSystemLocale()).toBeNull();

      const listener = vi.fn();
      const unsubscribe = subscribeDateFormat(listener);

      setActiveSystemLocale('de-CH');
      expect(listener).toHaveBeenCalledTimes(1);
      expect(getActiveSystemLocale()).toBe('de-CH');
      expect(getActiveResolvedDateFormat()).toBe('DD.MM.YYYY');
      expect(resolveDateFormat(getActiveDateFormat(), getActiveSystemLocale())).toBe('DD.MM.YYYY');

      setActiveDateFormat('MM/DD/YYYY');
      expect(listener).toHaveBeenCalledTimes(2);
      expect(getActiveResolvedDateFormat()).toBe('MM/DD/YYYY');

      setActiveSystemLocale('en-GB');
      expect(listener).toHaveBeenCalledTimes(3);
      expect(getActiveSystemLocale()).toBe('en-GB');
      expect(getActiveResolvedDateFormat()).toBe('MM/DD/YYYY');

      unsubscribe();
    });
  });
});
